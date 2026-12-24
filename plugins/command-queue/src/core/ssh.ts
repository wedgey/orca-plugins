/**
 * SSH host discovery, reverse tunnel manager (`ssh -R`), and remote setup/uninstall.
 *
 * How SSH hosts join the queue:
 * 1. The Orca plugin worker opens an authenticated reverse tunnel (`ssh -N -R 127.0.0.1:<remotePort>:127.0.0.1:<brokerPort> <target>`).
 * 2. Remote setup deploys the single-file `cli.mjs` bundle, `~/.agents/bin/command-queue`, `~/.agents/command-queue/broker.json`,
 *    and optionally Claude Code / Codex hooks onto the SSH host.
 * 3. In `shared` mode all hosts compete in one global queue; in `per-host` mode each host gets its own queue while still
 *    appearing in the single Orca panel with live progress, Stop, and Move controls.
 * 4. If the SSH tunnel drops, the remote CLI seamlessly falls back to its local file-backed queue on the SSH host.
 */

import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { HostSnapshot, SshHostConfig } from './types.ts'

export type OrcaDiscoveredHost = {
  kind: 'local' | 'ssh' | 'environment'
  name: string
  id: string
  selector: string
  platform?: string
  machineName?: string
  connected?: boolean
  connectionStatus?: string
}

export type OrcaDiscoveryResult = {
  hosts: OrcaDiscoveredHost[]
  orcaBin: string
  error: string | null
}

export type SshConfigEntry = {
  alias: string
  hostName?: string
  user?: string
  port?: number
}

/** Resolves Orca's CLI binary across macOS, Linux, and Windows because the plugin worker's PATH often omits it. */
export function resolveOrcaCli(opts?: {
  env?: NodeJS.ProcessEnv
  platform?: string
  execPath?: string
  home?: string
  exists?: (p: string) => boolean
}): { command: string; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = { ...(opts?.env ?? process.env) }
  const platform = opts?.platform ?? process.platform
  const execPath = opts?.execPath ?? process.execPath
  const home = opts?.home ?? (env.HOME || env.USERPROFILE || homedir())
  const exists = opts?.exists ?? existsSync

  if (platform === 'win32') {
    env.APPDATA ??= join(home, 'AppData', 'Roaming')
    env.LOCALAPPDATA ??= join(home, 'AppData', 'Local')
  }

  const explicit = env.ORCA_CMD?.trim() || env.ORCA_CLI_COMMAND?.trim()
  if (explicit && isAbsolute(explicit) && exists(explicit)) {
    return { command: explicit, env }
  }

  const candidates: string[] = []
  if (platform === 'win32') {
    const localApp = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
    candidates.push(
      join(dirname(execPath), 'resources', 'bin', 'orca.exe'),
      join(localApp, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'),
      join(home, '.orca', 'cli', 'bin', 'orca.exe'),
    )
  } else if (platform === 'darwin') {
    candidates.push(
      join(dirname(execPath), '..', 'Resources', 'bin', 'orca'),
      '/Applications/Orca.app/Contents/Resources/bin/orca',
      join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca'),
      join(home, '.orca', 'cli', 'bin', 'orca'),
      '/usr/local/bin/orca',
      '/opt/homebrew/bin/orca',
    )
  } else {
    candidates.push(
      join(dirname(execPath), 'resources', 'bin', 'orca'),
      join(dirname(execPath), 'bin', 'orca'),
      join(home, '.orca', 'cli', 'bin', 'orca'),
      '/usr/local/bin/orca',
    )
  }

  const found = candidates.find(exists)
  return { command: found ?? explicit ?? 'orca', env }
}

/** Parses non-wildcard `Host` entries from `~/.ssh/config` for enriching discovered Orca SSH targets. */
export function parseSshConfig(text: string): SshConfigEntry[] {
  const entries: SshConfigEntry[] = []
  let current: SshConfigEntry[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const m = /^(\S+)\s+(.*)$/.exec(line)
    if (!m?.[1] || !m[2]) continue
    const key = m[1].toLowerCase()
    const val = m[2].trim()
    if (key === 'host') {
      current = val
        .split(/\s+/)
        .filter((alias) => alias && !/[*?![\]]/.test(alias))
        .map((alias) => {
          const entry: SshConfigEntry = { alias }
          entries.push(entry)
          return entry
        })
    } else if (key === 'hostname') {
      for (const e of current) e.hostName ??= val
    } else if (key === 'user') {
      for (const e of current) e.user ??= val
    } else if (key === 'port') {
      const p = Number.parseInt(val, 10)
      if (Number.isFinite(p) && p > 0) for (const e of current) e.port ??= p
    }
  }
  return entries
}

export function readUserSshConfig(home: string = homedir()): SshConfigEntry[] {
  try {
    return parseSshConfig(readFileSync(join(home, '.ssh', 'config'), 'utf8'))
  } catch {
    return []
  }
}

/** Returns true for Git hosting SSH config entries (github.com, gitlab.com, etc.) that are not interactive dev hosts. */
export function isGitRemoteSshAlias(value: string): boolean {
  const clean = value.trim().toLowerCase().replace(/^[^@]+@/, '')
  if (!clean) return false
  const host = clean.split(/\s+/)[0] ?? ''
  return (
    host === 'github.com' ||
    host.startsWith('github.com-') ||
    host.startsWith('github.com.') ||
    host.endsWith('.github.com') ||
    host === 'gitlab.com' ||
    host.startsWith('gitlab.com-') ||
    host.endsWith('.gitlab.com') ||
    host === 'bitbucket.org' ||
    host.startsWith('bitbucket.org-') ||
    host === 'ssh.dev.azure.com' ||
    host === 'vs-ssh.visualstudio.com' ||
    /^git-codecommit\.[^.]+\.amazonaws\.com$/.test(host)
  )
}

/** Normalizes any Orca SSH target id to the `ssh:<id>` format used by `workspace.list` and `project.list`. */
export function normalizeSshHostId(rawId: string): string {
  const trimmed = rawId.trim()
  return trimmed.startsWith('ssh:') ? trimmed : `ssh:${trimmed}`
}

/** Splits an SSH target string like `ubuntu@10.0.0.5 -p 2222` into argv tokens safely without invoking a shell. */
export function splitSshTargetArgs(target: string): string[] {
  const trimmed = target.trim()
  if (!trimmed) throw new Error('SSH target must not be empty')
  if (/[;&|`$<>()\r\n]/.test(trimmed)) {
    throw new Error('SSH target contains disallowed shell metacharacters')
  }
  return trimmed.split(/\s+/).filter(Boolean)
}

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/

export function localIpv4Addresses(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): Set<string> {
  const set = new Set<string>()
  for (const entries of Object.values(interfaces)) {
    for (const info of entries ?? []) {
      if (!info.internal && info.family === 'IPv4' && info.address && !info.address.startsWith('169.254.')) {
        set.add(info.address)
      }
    }
  }
  return set
}

/** Returns true when a saved `directUrl` no longer matches the current broker port or host LAN IP. */
export function isDirectUrlStale(
  directUrl: string | undefined,
  brokerPort: number,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): boolean {
  if (!directUrl?.trim() || !Number.isFinite(brokerPort) || brokerPort <= 0) return true
  try {
    const parsed = new URL(directUrl.trim())
    const urlPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
    if (urlPort !== brokerPort) return true
    if (IPV4_RE.test(parsed.hostname) && parsed.hostname !== '127.0.0.1' && parsed.hostname !== '172.17.0.1') {
      const activeIps = localIpv4Addresses(interfaces)
      if (activeIps.size > 0 && !activeIps.has(parsed.hostname)) return true
    }
    return false
  } catch {
    return true
  }
}

/** Builds candidate direct broker URLs (containers, Tailscale, LAN) to probe before falling back to an SSH tunnel. */
export function collectDirectBrokerUrls(
  port: number,
  opts?: { preferredUrl?: string; interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]> },
): string[] {
  if (!Number.isFinite(port) || port <= 0) return []
  const urls: string[] = []
  const seen = new Set<string>()
  const add = (u: string) => {
    const clean = u.replace(/\/+$/, '')
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    urls.push(clean)
  }

  const ifaces = opts?.interfaces ?? networkInterfaces()
  const activeIps = localIpv4Addresses(ifaces)

  if (opts?.preferredUrl?.trim()) {
    try {
      const parsed = new URL(opts.preferredUrl.trim())
      const isDeadLanIp =
        IPV4_RE.test(parsed.hostname) &&
        parsed.hostname !== '127.0.0.1' &&
        parsed.hostname !== '172.17.0.1' &&
        activeIps.size > 0 &&
        !activeIps.has(parsed.hostname)
      if (!isDeadLanIp) {
        add(`${parsed.protocol}//${parsed.hostname}:${port}`)
      }
    } catch {
      /* ignore malformed preferred URL */
    }
  }

  // Container-to-host DNS aliases (Docker Desktop, OrbStack, DevPod, Podman)
  add(`http://host.docker.internal:${port}`)
  add(`http://host.containers.internal:${port}`)

  // Non-internal IPv4 addresses sorted: Tailscale CGNAT (100.64/10) -> RFC1918 LAN -> other
  const ranked: { rank: number; address: string }[] = []
  for (const entries of Object.values(ifaces)) {
    for (const info of entries ?? []) {
      if (info.internal || info.family !== 'IPv4' || !info.address) continue
      if (info.address.startsWith('169.254.')) continue
      const isTailscale = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(info.address)
      const isPrivate =
        info.address.startsWith('192.168.') ||
        info.address.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(info.address)
      ranked.push({ rank: isTailscale ? 0 : isPrivate ? 1 : 2, address: info.address })
    }
  }
  ranked.sort((a, b) => a.rank - b.rank)
  for (const item of ranked) {
    if (urls.length >= 9) break
    add(`http://${item.address}:${port}`)
  }

  // Linux Docker default bridge gateway fallback
  if (urls.length < 10) add(`http://172.17.0.1:${port}`)
  return urls
}

/** Parses OpenSSH's `Allocated port <N> for remote forward ...` output when using `-R 127.0.0.1:0:...`. */
export function parseAllocatedRemotePort(stderrText: string): number | null {
  const m = /Allocated port (\d+) for remote forward/i.exec(stderrText)
  if (!m) return null
  const port = Number.parseInt(m[1]!, 10)
  return Number.isFinite(port) && port >= 1024 && port <= 65535 ? port : null
}

/** Builds argv for `ssh` reverse tunnel forwarding remote loopback port (`0` = auto free port) -> local broker port. */
export function buildTunnelArgs(sshTarget: string, remotePort: number, localBrokerPort: number): string[] {
  const targetArgs = splitSshTargetArgs(sshTarget)
  const bindPort = Number.isFinite(remotePort) && remotePort >= 1024 && remotePort <= 65535 ? Math.floor(remotePort) : 0
  return [
    '-N',
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ClearAllForwardings=yes',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    '-R',
    `127.0.0.1:${bindPort}:127.0.0.1:${localBrokerPort}`,
    ...targetArgs,
  ]
}

/** Discovers SSH targets registered in Orca via the resolved `orca host list --json` CLI. */
export function discoverOrcaHosts(opts?: {
  orcaCmd?: string
  env?: NodeJS.ProcessEnv
  platform?: string
  execPath?: string
  home?: string
}): Promise<OrcaDiscoveryResult> {
  const resolved = opts?.orcaCmd ? { command: opts.orcaCmd, env: opts.env ?? process.env } : resolveOrcaCli(opts)
  return new Promise((resolve) => {
    execFile(
      resolved.command,
      ['host', 'list', '--json'],
      { timeout: 10_000, windowsHide: true, env: resolved.env },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr?.trim() || err.message
          resolve({ hosts: [], orcaBin: resolved.command, error: detail })
          return
        }
        try {
          const parsed = JSON.parse(stdout) as { ok?: boolean; result?: { hosts?: OrcaDiscoveredHost[] }; hosts?: OrcaDiscoveredHost[] }
          const list = parsed?.result?.hosts ?? parsed?.hosts
          if (!Array.isArray(list)) {
            resolve({ hosts: [], orcaBin: resolved.command, error: 'unexpected JSON from `orca host list --json`' })
            return
          }
          resolve({ hosts: list, orcaBin: resolved.command, error: null })
        } catch (parseErr) {
          resolve({
            hosts: [],
            orcaBin: resolved.command,
            error: `invalid JSON from ${resolved.command}: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
          })
        }
      },
    )
  })
}

/**
 * Calls back when ssh ended and its output is complete: `exit` can come before the last output. A shared connection
 * that ssh leaves in the background can hold the output open, so the wait has a limit.
 */
function onFinished(child: ChildProcess, done: (code: number | null) => void): void {
  child.once('exit', (code) => {
    const timer = setTimeout(finish, 1000)
    child.once('close', finish)
    function finish() {
      clearTimeout(timer)
      child.off('close', finish)
      done(code)
    }
  })
}

/** ssh can end before it reads the script. Its exit code reports that, and an unhandled error would stop the worker. */
function sendScript(child: ChildProcess, script: string): void {
  child.stdin?.on('error', () => undefined)
  child.stdin?.end(script)
}

export type TunnelStatus = {
  hostId: string
  state: 'connected' | 'connecting' | 'disconnected' | 'error'
  error: string | null
  activePort?: number | null
}

export type SshTunnelManager = {
  sync(hosts: SshHostConfig[], brokerPort: number): void
  connect(host: SshHostConfig, brokerPort: number): void
  disconnect(hostId: string): void
  activePort(hostId: string): number | null
  statuses(): Map<string, TunnelStatus>
  hostSnapshots(hosts: SshHostConfig[]): HostSnapshot[]
  stopAll(): void
}

export function hostUsesDirectConnection(host: SshHostConfig): boolean {
  return Boolean(host.directUrl && host.connectionMode !== 'tunnel')
}

const PORT_TRIES = 4

export function createSshTunnelManager(
  onChange?: () => void,
  /** Each connection calls this, also one on a saved port: the host's broker.json can point elsewhere by then. */
  onAllocatedPort?: (host: SshHostConfig, port: number) => void,
  portRetryMs = 1000,
): SshTunnelManager {
  type Entry = {
    host: SshHostConfig
    brokerPort: number
    proc: ChildProcess | null
    state: TunnelStatus['state']
    error: string | null
    activePort: number
    forceDynamic: boolean
    reconnectTimer: NodeJS.Timeout | null
    attempts: number
    collisions: number
    stopped: boolean
  }

  const entries = new Map<string, Entry>()

  const onProcessExit = () => {
    for (const entry of entries.values()) {
      if (entry.proc) {
        try {
          entry.proc.kill('SIGTERM')
        } catch {
          /* ignore */
        }
      }
    }
  }
  process.on('exit', onProcessExit)

  const launch = (entry: Entry) => {
    if (entry.stopped || !entry.host.sshTarget.trim() || entry.brokerPort <= 0) return
    const requestedPort = entry.forceDynamic ? 0 : entry.host.remotePort
    let args: string[]
    try {
      args = buildTunnelArgs(entry.host.sshTarget, requestedPort, entry.brokerPort)
    } catch (err) {
      entry.state = 'error'
      entry.error = err instanceof Error ? err.message : String(err)
      onChange?.()
      return
    }

    entry.state = 'connecting'
    entry.error = null
    entry.activePort = requestedPort
    onChange?.()

    const child = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    entry.proc = child

    let stderrBuf = ''
    let notifiedPort = false

    // Consider fixed-port tunnel healthy if ssh stays up for 1.5s without immediate ExitOnForwardFailure
    const healthyTimer = setTimeout(() => {
      if (entry.proc === child && !entry.stopped && entry.state !== 'connected') {
        entry.state = 'connected'
        entry.attempts = 0
        entry.error = null
        if (requestedPort !== 0) onAllocatedPort?.(entry.host, requestedPort)
        onChange?.()
      }
    }, 1500)
    healthyTimer.unref()

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-1024)
      if (!notifiedPort && entry.proc === child && !entry.stopped) {
        const allocated = parseAllocatedRemotePort(stderrBuf)
        if (allocated) {
          notifiedPort = true
          clearTimeout(healthyTimer)
          entry.activePort = allocated
          // A reconnect asks for this port again
          entry.host = { ...entry.host, remotePort: allocated }
          entry.forceDynamic = false
          entry.collisions = 0
          entry.state = 'connected'
          entry.attempts = 0
          entry.error = null
          onAllocatedPort?.(entry.host, allocated)
          onChange?.()
        }
      }
    })

    child.on('error', (err) => {
      clearTimeout(healthyTimer)
      if (entry.proc !== child) return
      entry.proc = null
      entry.state = 'error'
      entry.error = err.message
      onChange?.()
    })

    child.on('exit', (code) => {
      clearTimeout(healthyTimer)
      if (entry.proc !== child) return
      entry.proc = null
      if (entry.stopped) {
        entry.state = 'disconnected'
        entry.error = null
        onChange?.()
        return
      }
      // The listener of the last session can hold a fixed remote port for a moment. Running CLIs know that port, so
      // try it again before a switch to dynamic port 0.
      if (requestedPort !== 0 && /remote port forwarding failed/i.test(stderrBuf)) {
        entry.collisions += 1
        entry.forceDynamic = entry.collisions >= PORT_TRIES
        entry.state = 'connecting'
        entry.error = null
        onChange?.()
        entry.reconnectTimer = setTimeout(() => {
          entry.reconnectTimer = null
          launch(entry)
        }, portRetryMs)
        entry.reconnectTimer.unref()
        return
      }
      entry.attempts += 1
      // Not in the healthy timer: a slow connection passes that before it reports a collision
      entry.collisions = 0
      entry.state = 'error'
      entry.error = stderrBuf.trim() || `ssh exited with code ${code ?? 'unknown'}`
      onChange?.()
      const backoffMs = Math.min(30_000, 2000 * 2 ** Math.min(entry.attempts - 1, 4))
      entry.reconnectTimer = setTimeout(() => {
        entry.reconnectTimer = null
        launch(entry)
      }, backoffMs)
      entry.reconnectTimer.unref()
    })
  }

  const teardown = (hostId: string) => {
    const entry = entries.get(hostId)
    if (!entry) return
    entry.stopped = true
    if (entry.reconnectTimer) {
      clearTimeout(entry.reconnectTimer)
      entry.reconnectTimer = null
    }
    if (entry.proc) {
      entry.proc.kill('SIGTERM')
      entry.proc = null
    }
    entry.state = 'disconnected'
    entry.error = null
    entries.delete(hostId)
  }

  return {
    sync(hosts, brokerPort) {
      const wanted = new Set(
        hosts
          .filter((h) => h.enabled && h.sshTarget.trim() && !hostUsesDirectConnection(h))
          .map((h) => h.id),
      )
      for (const id of [...entries.keys()]) {
        if (!wanted.has(id)) teardown(id)
      }
      for (const host of hosts) {
        if (!wanted.has(host.id)) continue
        const existing = entries.get(host.id)
        if (
          existing &&
          existing.host.sshTarget === host.sshTarget &&
          (existing.host.remotePort === host.remotePort || existing.forceDynamic) &&
          existing.brokerPort === brokerPort
        ) {
          existing.host = host
          continue
        }
        if (existing) teardown(host.id)
        const entry: Entry = {
          host,
          brokerPort,
          proc: null,
          state: 'disconnected',
          error: null,
          activePort: host.remotePort,
          forceDynamic: host.remotePort === 0,
          reconnectTimer: null,
          attempts: 0,
          collisions: 0,
          stopped: false,
        }
        entries.set(host.id, entry)
        launch(entry)
      }
    },
    connect(host, brokerPort) {
      teardown(host.id)
      if (hostUsesDirectConnection(host)) {
        onChange?.()
        return
      }
      const entry: Entry = {
        host,
        brokerPort,
        proc: null,
        state: 'disconnected',
        error: null,
        activePort: host.remotePort,
        forceDynamic: host.remotePort === 0,
        reconnectTimer: null,
        attempts: 0,
        collisions: 0,
        stopped: false,
      }
      entries.set(host.id, entry)
      launch(entry)
    },
    disconnect(hostId) {
      teardown(hostId)
      onChange?.()
    },
    activePort(hostId) {
      const e = entries.get(hostId)
      return e && e.activePort > 0 ? e.activePort : null
    },
    statuses() {
      const out = new Map<string, TunnelStatus>()
      for (const [id, e] of entries) {
        out.set(id, { hostId: id, state: e.state, error: e.error, activePort: e.activePort > 0 ? e.activePort : null })
      }
      return out
    },
    hostSnapshots(hosts) {
      return hosts.map<HostSnapshot>((h) => {
        if (hostUsesDirectConnection(h)) {
          return {
            hostId: h.id,
            hostName: h.name,
            platform: h.platform ?? 'unknown',
            kind: 'ssh',
            connected: h.enabled !== false && Boolean(h.remoteSetupAt),
            connectionMode: 'direct',
            ...(h.directUrl ? { directUrl: h.directUrl } : {}),
            tunnelError: null,
            sshTarget: h.sshTarget,
            remotePort: h.remotePort,
            lastSeenAt: null,
            machine: null,
          }
        }
        const e = entries.get(h.id)
        return {
          hostId: h.id,
          hostName: h.name,
          platform: h.platform ?? 'unknown',
          kind: 'ssh',
          connected: e?.state === 'connected',
          connectionMode: 'tunnel',
          tunnelState: e?.state ?? 'disconnected',
          tunnelError: e?.error ?? null,
          sshTarget: h.sshTarget,
          remotePort: e && e.activePort > 0 ? e.activePort : h.remotePort,
          lastSeenAt: null,
          machine: null,
        }
      })
    },
    stopAll() {
      process.off('exit', onProcessExit)
      for (const id of [...entries.keys()]) teardown(id)
    },
  }
}

/**
 * Generates a self-contained remote bootstrap Node script executed over `ssh <target> node -`.
 * Writes `~/.agents/command-queue/cli.mjs`, `~/.agents/bin/command-queue`, `broker.json`,
 * optionally probes candidate direct broker URLs (so no SSH tunnel is needed when directly reachable),
 * and optionally installs/removes hooks.
 */
export function buildRemoteInstallScript(opts: {
  cliSourceBase64: string
  brokerUrl: string
  brokerToken: string
  hostId: string
  hostName: string
  installHooks: boolean | ('claude' | 'codex' | 'antigravity')[]
  removeHooks?: ('claude' | 'codex' | 'antigravity')[]
  candidateDirectUrls?: string[]
}): string {
  const hookAgents =
    opts.installHooks === true
      ? ['claude', 'codex', 'antigravity']
      : Array.isArray(opts.installHooks)
        ? opts.installHooks
        : []
  const payload = JSON.stringify({
    cliSourceBase64: opts.cliSourceBase64,
    broker: {
      url: opts.brokerUrl,
      token: opts.brokerToken,
      hostId: opts.hostId,
      hostName: opts.hostName,
      updatedAt: Date.now(),
    },
    hookAgents,
    removeHookAgents: opts.removeHooks ?? [],
    candidateDirectUrls: opts.candidateDirectUrls ?? [],
  })
  return [
    'const fs = require("node:fs");',
    'const http = require("node:http");',
    'const https = require("node:https");',
    'const os = require("node:os");',
    'const path = require("node:path");',
    'const { execFileSync } = require("node:child_process");',
    `const data = ${payload};`,
    'function probeUrl(baseUrl, token) {',
    '  return new Promise((resolve) => {',
    '    let done = false;',
    '    const finish = (ok) => { if (!done) { done = true; resolve(ok ? baseUrl : null); } };',
    '    try {',
    '      const u = new URL("/v1/health", baseUrl);',
    '      const mod = u.protocol === "https:" ? https : http;',
    '      const req = mod.request(u, { method: "GET", headers: { authorization: "Bearer " + token }, timeout: 1500 }, (res) => {',
    '        let body = "";',
    '        res.on("data", (c) => { body += c.toString("utf8"); });',
    '        res.on("end", () => {',
    '          if (res.statusCode === 200 && body.includes(\'"ok":true\')) finish(true);',
    '          else finish(false);',
    '        });',
    '      });',
    '      req.on("timeout", () => { req.destroy(); finish(false); });',
    '      req.on("error", () => finish(false));',
    '      req.end();',
    '    } catch { finish(false); }',
    '  });',
    '}',
    'async function findDirectUrl(urls, token) {',
    '  if (!Array.isArray(urls) || urls.length === 0) return null;',
    '  return new Promise((resolve) => {',
    '    let pending = urls.length;',
    '    let settled = false;',
    '    for (const u of urls) {',
    '      probeUrl(u, token).then((hit) => {',
    '        if (hit && !settled) { settled = true; resolve(hit); return; }',
    '        pending -= 1;',
    '        if (pending === 0 && !settled) { settled = true; resolve(null); }',
    '      });',
    '    }',
    '  });',
    '}',
    '(async () => {',
    '  const home = os.homedir();',
    '  const root = path.join(home, ".agents", "command-queue");',
    '  const binDir = path.join(home, ".agents", "bin");',
    '  fs.mkdirSync(root, { recursive: true });',
    '  fs.mkdirSync(binDir, { recursive: true });',
    '  const cliPath = path.join(root, "cli.mjs");',
    '  fs.writeFileSync(cliPath, Buffer.from(data.cliSourceBase64, "base64"));',
    '  const directUrl = await findDirectUrl(data.candidateDirectUrls, data.broker.token);',
    '  const finalUrl = directUrl || data.broker.url;',
    '  if (finalUrl) {',
    '    fs.writeFileSync(path.join(root, "broker.json"), JSON.stringify({ ...data.broker, url: finalUrl }, null, 2) + "\\n", { mode: 0o600 });',
    '  }',
    '  const isWin = process.platform === "win32";',
    '  const launcher = path.join(binDir, isWin ? "command-queue.cmd" : "command-queue");',
    '  if (isWin) {',
    '    fs.writeFileSync(launcher, `@echo off\\r\\n"${process.execPath}" "${cliPath}" %*\\r\\n`);',
    '  } else {',
    '    fs.writeFileSync(launcher, `#!/usr/bin/env sh\\nexec "${process.execPath}" "${cliPath}" "$@"\\n`);',
    '    fs.chmodSync(launcher, 0o755);',
    '  }',
    '  if (data.hookAgents.length > 0) {',
    '    execFileSync(process.execPath, [cliPath, "install-hooks", ...data.hookAgents], { stdio: "inherit" });',
    '  }',
    '  if (data.removeHookAgents.length > 0) {',
    '    execFileSync(process.execPath, [cliPath, "uninstall-hooks", ...data.removeHookAgents], { stdio: "inherit" });',
    '  }',
    '  let installedHooks = [];',
    '  try {',
    '    const rawInspect = execFileSync(process.execPath, [cliPath, "inspect-hooks"], { encoding: "utf8" });',
    '    const parsedInspect = JSON.parse(rawInspect.trim().split("\\n").pop() || "{}");',
    '    if (Array.isArray(parsedInspect.hooks)) {',
    '      installedHooks = parsedInspect.hooks.filter((h) => h && h.installed).map((h) => h.agent);',
    '    }',
    '  } catch {}',
    '  process.stdout.write(JSON.stringify({ ok: true, platform: process.platform, home, hostname: os.hostname(), launcher, cliPath, directUrl, installedHooks }) + "\\n");',
    '})().catch((err) => {',
    '  process.stderr.write((err && err.message ? err.message : String(err)) + "\\n");',
    '  process.exit(1);',
    '});',
  ].join('\n')
}

export function installOnSshHost(opts: {
  sshTarget: string
  cliBundlePath: string
  remotePort: number
  brokerToken: string
  hostId: string
  hostName: string
  installHooks?: boolean | ('claude' | 'codex' | 'antigravity')[]
  removeHooks?: ('claude' | 'codex' | 'antigravity')[]
  candidateDirectUrls?: string[]
}): Promise<{
  ok: boolean
  output?: string
  error?: string
  platform?: string
  home?: string
  directUrl?: string | null
  installedHooks?: ('claude' | 'codex' | 'antigravity')[]
}> {
  let cliBase64: string
  try {
    cliBase64 = readFileSync(opts.cliBundlePath).toString('base64')
  } catch (err) {
    return Promise.resolve({ ok: false, error: `CLI bundle missing at ${opts.cliBundlePath}: ${err instanceof Error ? err.message : String(err)}` })
  }
  const script = buildRemoteInstallScript({
    cliSourceBase64: cliBase64,
    brokerUrl: opts.remotePort > 0 ? `http://127.0.0.1:${opts.remotePort}` : '',
    brokerToken: opts.brokerToken,
    hostId: opts.hostId,
    hostName: opts.hostName,
    installHooks: opts.installHooks ?? true,
    removeHooks: opts.removeHooks,
    candidateDirectUrls: opts.candidateDirectUrls,
  })
  let targetArgs: string[]
  try {
    targetArgs = splitSshTargetArgs(opts.sshTarget)
  } catch (err) {
    return Promise.resolve({ ok: false, error: err instanceof Error ? err.message : String(err) })
  }

  return new Promise((resolve) => {
    const child = spawn(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', ...targetArgs, 'node', '-'],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    )
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (c: Buffer) => {
      stdout += c.toString('utf8')
    })
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8')
    })
    child.on('error', (err) => resolve({ ok: false, error: err.message }))
    onFinished(child, (code) => {
      if (code !== 0) {
        resolve({ ok: false, error: stderr.trim() || `ssh exited with code ${code}` })
        return
      }
      try {
        const lastLine = stdout.trim().split('\n').pop() ?? ''
        const parsed = JSON.parse(lastLine) as {
          platform?: string
          home?: string
          directUrl?: string | null
          installedHooks?: ('claude' | 'codex' | 'antigravity')[]
        }
        resolve({
          ok: true,
          output: stdout.trim(),
          platform: parsed.platform,
          home: typeof parsed.home === 'string' && parsed.home ? parsed.home : undefined,
          directUrl: parsed.directUrl ?? null,
          installedHooks: Array.isArray(parsed.installedHooks) ? parsed.installedHooks : undefined,
        })
      } catch {
        resolve({ ok: true, output: stdout.trim(), directUrl: null })
      }
    })
    sendScript(child, script)
  })
}

/**
 * Probes candidate direct broker URLs from inside an SSH host and updates `~/.agents/command-queue/broker.json`
 * with the first reachable URL. Returns `{ ok: true, directUrl: null }` when no direct URL is reachable.
 */
export function probeAndWriteRemoteBroker(opts: {
  sshTarget: string
  candidateDirectUrls: string[]
  brokerToken: string
  hostId: string
  hostName: string
}): Promise<{ ok: boolean; directUrl?: string | null; error?: string }> {
  let targetArgs: string[]
  try {
    targetArgs = splitSshTargetArgs(opts.sshTarget)
  } catch (err) {
    return Promise.resolve({ ok: false, error: err instanceof Error ? err.message : String(err) })
  }
  const payload = JSON.stringify({
    candidates: opts.candidateDirectUrls,
    token: opts.brokerToken,
    hostId: opts.hostId,
    hostName: opts.hostName,
  })
  const script = [
    'const fs = require("node:fs");',
    'const os = require("node:os");',
    'const path = require("node:path");',
    'const http = require("node:http");',
    `const data = ${payload};`,
    'function probe(u) {',
    '  return new Promise((resolve) => {',
    '    let done = false;',
    '    const finish = (v) => { if (!done) { done = true; resolve(v); } };',
    '    try {',
    '      const req = http.get(u.replace(/\\/+$/, "") + "/v1/health", { headers: { Authorization: "Bearer " + data.token }, timeout: 1200 }, (res) => {',
    '        res.resume();',
    '        finish(res.statusCode === 200 ? u : null);',
    '      });',
    '      req.on("timeout", () => { req.destroy(); finish(null); });',
    '      req.on("error", () => finish(null));',
    '    } catch { finish(null); }',
    '  });',
    '}',
    '(async () => {',
    '  let chosen = null;',
    '  for (const u of data.candidates) {',
    '    const hit = await probe(u);',
    '    if (hit) { chosen = hit; break; }',
    '  }',
    '  if (chosen) {',
    '    const root = path.join(os.homedir(), ".agents", "command-queue");',
    '    fs.mkdirSync(root, { recursive: true });',
    '    const info = { url: chosen, token: data.token, hostId: data.hostId, hostName: data.hostName, updatedAt: Date.now() };',
    '    fs.writeFileSync(path.join(root, "broker.json"), JSON.stringify(info, null, 2) + "\\n", { mode: 0o600 });',
    '  }',
    '  process.stdout.write(JSON.stringify({ directUrl: chosen }) + "\\n");',
    '})();',
  ].join('\n')
  return new Promise((resolve) => {
    const child = spawn(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', ...targetArgs, 'node', '-'],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    )
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (c: Buffer) => {
      stdout += c.toString('utf8')
    })
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8')
    })
    child.on('error', (err) => resolve({ ok: false, error: err.message }))
    onFinished(child, (code) => {
      if (code !== 0) {
        resolve({ ok: false, error: stderr.trim() || `ssh exit ${code}` })
        return
      }
      try {
        const last = stdout.trim().split('\n').pop() ?? '{}'
        const parsed = JSON.parse(last) as { directUrl?: string | null }
        resolve({ ok: true, directUrl: parsed.directUrl ?? null })
      } catch {
        resolve({ ok: true, directUrl: null })
      }
    })
    sendScript(child, script)
  })
}

/** Updates only `~/.agents/command-queue/broker.json` on an SSH host (used when a dynamic tunnel allocates a new port). */
export function writeRemoteBrokerFile(opts: {
  sshTarget: string
  brokerUrl: string
  brokerToken: string
  hostId: string
  hostName: string
}): Promise<{ ok: boolean; error?: string }> {
  let targetArgs: string[]
  try {
    targetArgs = splitSshTargetArgs(opts.sshTarget)
  } catch (err) {
    return Promise.resolve({ ok: false, error: err instanceof Error ? err.message : String(err) })
  }
  const broker = JSON.stringify({
    url: opts.brokerUrl,
    token: opts.brokerToken,
    hostId: opts.hostId,
    hostName: opts.hostName,
    updatedAt: Date.now(),
  })
  const script = [
    'const fs = require("node:fs");',
    'const os = require("node:os");',
    'const path = require("node:path");',
    'const root = path.join(os.homedir(), ".agents", "command-queue");',
    'fs.mkdirSync(root, { recursive: true });',
    `fs.writeFileSync(path.join(root, "broker.json"), JSON.stringify(${broker}, null, 2) + "\\n", { mode: 0o600 });`,
  ].join('\n')
  return new Promise((resolve) => {
    const child = spawn(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', ...targetArgs, 'node', '-'],
      { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true },
    )
    let stderr = ''
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8')
    })
    child.on('error', (err) => resolve({ ok: false, error: err.message }))
    onFinished(child, (code) => resolve(code === 0 ? { ok: true } : { ok: false, error: stderr.trim() || `ssh exit ${code}` }))
    sendScript(child, script)
  })
}

export function uninstallOnSshHost(sshTarget: string, timeoutMs = 60_000): Promise<{ ok: boolean; error?: string }> {
  let targetArgs: string[]
  try {
    targetArgs = splitSshTargetArgs(sshTarget)
  } catch (err) {
    return Promise.resolve({ ok: false, error: err instanceof Error ? err.message : String(err) })
  }
  const script = [
    'const fs = require("node:fs");',
    'const os = require("node:os");',
    'const path = require("node:path");',
    'const { execFileSync } = require("node:child_process");',
    'const home = os.homedir();',
    'const cli = path.join(home, ".agents", "command-queue", "cli.mjs");',
    'if (fs.existsSync(cli)) { try { execFileSync(process.execPath, [cli, "uninstall-hooks"], { stdio: "ignore" }); } catch {} }',
    'fs.rmSync(path.join(home, ".agents", "bin", "command-queue"), { force: true });',
    'fs.rmSync(path.join(home, ".agents", "bin", "command-queue.cmd"), { force: true });',
    'fs.rmSync(path.join(home, ".agents", "command-queue"), { recursive: true, force: true });',
  ].join('\n')

  return new Promise((resolve) => {
    const child = spawn(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', ...targetArgs, 'node', '-'],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    )
    let stderr = ''
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8')
    })
    const timer = setTimeout(() => {
      child.kill()
      resolve({ ok: false, error: `timed out after ${timeoutMs / 1000}s` })
    }, timeoutMs)
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ ok: false, error: err.message })
    })
    onFinished(child, (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? { ok: true } : { ok: false, error: stderr.trim() || `ssh exited with code ${code}` })
    })
    sendScript(child, script)
  })
}

export function formatManualSshTunnelCommand(sshTarget: string, remotePort: number, localBrokerPort: number): string {
  return `ssh -N -R 127.0.0.1:${remotePort}:127.0.0.1:${localBrokerPort} ${sshTarget}`
}
