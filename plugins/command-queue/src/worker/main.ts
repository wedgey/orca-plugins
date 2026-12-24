import { execFile } from 'node:child_process'
import { existsSync, type FSWatcher, mkdirSync, rmSync, watch } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import { createQueueBroker, type QueueBroker } from '../core/broker.ts'
import { summarizeCapacity } from '../core/capacity.ts'
import { typedQueued } from '../core/classify.ts'
import { normalizeConfig, readConfig, writeConfig } from '../core/config.ts'
import { ALL_HOOK_AGENTS, type HookAgent, inspectHook, installHook, removeHook } from '../core/hooks.ts'
import { createHostMetricsReader, type HostMetricsReader } from '../core/host-metrics.ts'
import { checkLauncher, installLauncher, launcherPath, removeLauncher } from '../core/launcher.ts'
import { cancelLocalTicket, moveLocalTicket, stopLocalSlot } from '../core/local-queue.ts'
import { resolvePaths, validQueueName } from '../core/paths.ts'
import { checkSkill, installSkill, removeSkill } from '../core/skill.ts'
import {
  collectDirectBrokerUrls,
  createSshTunnelManager,
  discoverOrcaHosts,
  hostUsesDirectConnection,
  installOnSshHost,
  isDirectUrlStale,
  isGitRemoteSshAlias,
  localIpv4Addresses,
  normalizeSshHostId,
  probeAndWriteRemoteBroker,
  readUserSshConfig,
  type SshTunnelManager,
  uninstallOnSshHost,
  writeRemoteBrokerFile,
} from '../core/ssh.ts'
import type { HostScope, QueueConfig, SshHostConfig } from '../core/types.ts'
import { findWorkspace, readPairedWorkspaces, type WorkspaceInfo, workspaceHostId, workspaceLabel } from '../core/workspaces.ts'
import type { ActionResult, InstallState, PanelStatePayload } from '../protocol.ts'

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI_BUNDLE = join(PLUGIN_ROOT, 'dist', 'cli.mjs')
const CLI_TS_FALLBACK = join(PLUGIN_ROOT, 'src', 'cli', 'main.ts')
const SKILL_SOURCE = join(PLUGIN_ROOT, 'skill', 'command-queue', 'SKILL.md')
const ASK_ORCA_MS = 60_000
const PAIRED_EVERY_MS = 300_000

let broker: QueueBroker | null = null
let tunnels: SshTunnelManager | null = null
let hostMetrics: HostMetricsReader | null = null
let watchers: FSWatcher[] = []
let pollTimer: NodeJS.Timeout | null = null
let debounceTimer: NodeJS.Timeout | null = null
const disposables: { dispose(): void }[] = []

const execFileAsync = promisify(execFile)

function withoutRemoteSetup(host: SshHostConfig): SshHostConfig {
  const { remoteSetupAt: _dropTs, installedHooks: _dropHooks, directUrl: _dropDirect, ...rest } = host
  return { ...rest, enabled: false }
}

function resolveCliEntry(): string {
  return existsSync(CLI_BUNDLE) ? CLI_BUNDLE : CLI_TS_FALLBACK
}

function findOrcaCli(): string | null {
  const binName = process.platform === 'win32' ? 'orca.exe' : 'orca'
  const home = os.homedir()
  const appBundleMatch = /^(.*\.app)\/Contents\//.exec(process.execPath)
  const candidates = [
    process.env.ORCA_CLI,
    process.env.ORCA_USER_DATA_PATH ? join(process.env.ORCA_USER_DATA_PATH, 'cli', 'bin', binName) : null,
    appBundleMatch?.[1] ? join(appBundleMatch[1], 'Contents', 'Resources', 'cli', 'bin', binName) : null,
    // macOS default Electron userData paths
    join(home, 'Library', 'Application Support', 'Orca', 'cli', 'bin', binName),
    join(home, 'Library', 'Application Support', 'Orca Dev', 'cli', 'bin', binName),
    join(home, 'Library', 'Application Support', 'orca', 'cli', 'bin', binName),
    '/Applications/Orca.app/Contents/Resources/cli/bin/orca',
    join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'cli', 'bin', binName),
    // Linux / cross-platform paths
    join(home, '.orca', 'cli', 'bin', binName),
    join(home, '.local', 'bin', binName),
    '/opt/homebrew/bin/orca',
    '/usr/local/bin/orca',
    // Windows paths
    process.env.APPDATA ? join(process.env.APPDATA, 'Orca', 'cli', 'bin', binName) : null,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Orca', 'cli', 'bin', binName) : null,
  ].filter((p): p is string => Boolean(p))
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function buildOrcaCliEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  delete env.NODE_REPL_EXTERNAL_MODULE
  delete env.ORCA_ENVIRONMENT
  delete env.ORCA_PAIRING_CODE
  if (process.platform !== 'win32') {
    const home = os.homedir()
    const extraDirs = [
      join(home, 'Library', 'Application Support', 'Orca', 'cli', 'bin'),
      join(home, '.orca', 'cli', 'bin'),
      join(home, '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
    ]
    const current = (env.PATH ?? '').split(':').filter(Boolean)
    env.PATH = [...new Set([...extraDirs, ...current])].join(':')
  }
  return env
}

function extractPluginKeyFromListJson(stdout: string): string | null {
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>
    const rawResult = parsed.result ?? parsed.data ?? parsed
    const candidates: unknown[] = Array.isArray(rawResult)
      ? rawResult
      : rawResult && typeof rawResult === 'object'
        ? Array.isArray((rawResult as Record<string, unknown>).plugins)
          ? ((rawResult as Record<string, unknown>).plugins as unknown[])
          : Array.isArray((rawResult as Record<string, unknown>).items)
            ? ((rawResult as Record<string, unknown>).items as unknown[])
            : []
        : []
    for (const item of candidates) {
      if (!item || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      const key = typeof obj.key === 'string' ? obj.key : typeof obj.pluginKey === 'string' ? obj.pluginKey : null
      const id = typeof obj.id === 'string' ? obj.id : null
      if (id === 'command-queue' || key === 'command-queue' || key?.endsWith('.command-queue')) {
        return key ?? (id ? `local.${id}` : null)
      }
    }
  } catch {
    /* ignore invalid JSON */
  }
  return null
}

function formatMemShort(kb: number | null | undefined): string | null {
  if (kb === null || kb === undefined || !Number.isFinite(kb)) return null
  return kb < 1024 * 1024 ? `${Math.round(kb / 1024)} MB` : `${(kb / 1024 / 1024).toFixed(1)} GB`
}

function unwrapShortCommand(raw: string | null): string {
  if (!raw?.trim()) return '(unknown)'
  let s = raw.trim()
  const hq = /^(?:&\s+)?(?:'[^']*'|[^ ]*?)command-queue(?:\.cmd)?\s+run\b[\s\S]*?\s--\s+([\s\S]+)$/.exec(s)
  if (hq?.[1]) s = hq[1].trim()
  for (let i = 0; i < 2; i += 1) {
    const sh = /^(?:(?:ba|z|da)?sh|pwsh(?:\.exe)?|powershell(?:\.exe)?)\s+(?:-[a-z]*c|-Command)\s+([\s\S]+)$/i.exec(s)
    if (!sh?.[1]) break
    s = sh[1].trim().replace(/^['"]|['"]$/g, '').trim()
  }
  const cd = /^(?:cd|Set-Location)\s+(?:'([^']+)'|"([^"]+)"|([^\s&;|'"]+))\s*(?:&&|;)\s*([\s\S]+)$/i.exec(s)
  if (cd?.[4]) s = cd[4].trim()
  while (/^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+/.test(s)) {
    s = s.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+/, '')
  }
  return s.length > 44 ? `${s.slice(0, 41)}...` : s
}

function formatHostCpuShort(machine: PanelStatePayload['status']['machine']): string {
  return machine.cpuPct !== null && machine.cpuPct !== undefined
    ? `${machine.cpuPct}% CPU`
    : `load ${machine.load1.toFixed(1)}/${machine.cores}`
}

function formatQueueSummary(payload: PanelStatePayload): string {
  const { queues, machine, hostScope, hosts } = payload.status
  const holders = queues.flatMap((q) => q.holders)
  const waiters = queues.flatMap((q) => q.waiters)
  const freeRam = formatMemShort(machine.memAvailKb)
  const scopeLabel = hostScope === 'shared' ? 'all hosts' : hostScope === 'grouped' ? 'host groups' : 'per-host'
  const connectedHosts = hosts.filter((h) => h.connected).length
  const cpuLabel = formatHostCpuShort(machine)
  const header = `Command Queue (${scopeLabel} · ${connectedHosts} host${connectedHosts === 1 ? '' : 's'}) · ${cpuLabel}${freeRam ? ` · ${freeRam} free` : ''}`
  if (holders.length === 0 && waiters.length === 0) {
    return `${header}\nIdle — no heavy commands running or queued.`
  }
  const lines = [header]
  for (const h of holders) {
    const res = [h.cpuPct !== null ? `${h.cpuPct}% CPU` : null, formatMemShort(h.memKb)].filter(Boolean).join(', ')
    const stateTag = h.stalled ? ' [STALLED]' : ''
    const title = h.matchedCommand?.trim() || unwrapShortCommand(h.command)
    lines.push(`• [${h.queue}] ${title}${res ? ` (${res})` : ''}${stateTag}`)
  }
  if (waiters.length > 0) {
    lines.push(
      `Queued (${waiters.length}): ${waiters.slice(0, 3).map((w) => w.matchedCommand?.trim() || unwrapShortCommand(w.command)).join(', ')}`,
    )
  }
  return lines.join('\n')
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const paths = resolvePaths()
  mkdirSync(paths.root, { recursive: true })

  let config: QueueConfig = readConfig(paths.config)
  let lastNote: string | null = null
  const workspacesById = new Map<string, WorkspaceInfo>()
  let workspaceList: WorkspaceInfo[] = []
  let workspaceSig = ''

  const syncFromOrcaSettings = async () => {
    try {
      const s = await orca.settings.get()
      let changed = false
      const next = structuredClone(config)
      if (s.hostScope === 'per-host' || s.hostScope === 'grouped' || s.hostScope === 'shared') {
        if (next.hostScope !== s.hostScope) {
          next.hostScope = s.hostScope
          changed = true
        }
      }
      if (typeof s.testsSlots === 'number' && s.testsSlots >= 1 && s.testsSlots <= 64) {
        const tLane = next.lanes.find((l) => l.id === 'tests')
        if (tLane && tLane.slots !== s.testsSlots) {
          tLane.slots = Math.floor(s.testsSlots)
          changed = true
        }
      }
      if (typeof s.e2eSlots === 'number' && s.e2eSlots >= 1 && s.e2eSlots <= 64) {
        const eLane = next.lanes.find((l) => l.id === 'e2e')
        if (eLane && eLane.slots !== s.e2eSlots) {
          eLane.slots = Math.floor(s.e2eSlots)
          changed = true
        }
      }
      if (typeof s.minFreeMb === 'number' && s.minFreeMb >= 0 && next.minFreeMb !== s.minFreeMb) {
        next.minFreeMb = Math.floor(s.minFreeMb)
        changed = true
      }
      if (typeof s.stallMinutes === 'number' && s.stallMinutes >= 0 && next.stallMinutes !== s.stallMinutes) {
        next.stallMinutes = Math.floor(s.stallMinutes)
        changed = true
      }
      if (typeof s.autoRewriteClaude === 'boolean' && next.autoRewriteClaude !== s.autoRewriteClaude) {
        next.autoRewriteClaude = s.autoRewriteClaude
        changed = true
      }
      if (changed) {
        config = writeConfig(paths.config, next)
      }
    } catch (err) {
      orca.log(`settings sync skipped: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const pushToOrcaSettings = async (cfg: QueueConfig) => {
    try {
      await orca.settings.set('hostScope', cfg.hostScope)
      await orca.settings.set('testsSlots', cfg.queues.tests ?? 2)
      await orca.settings.set('e2eSlots', cfg.queues.e2e ?? 1)
      await orca.settings.set('minFreeMb', cfg.minFreeMb)
      await orca.settings.set('stallMinutes', cfg.stallMinutes)
      await orca.settings.set('autoRewriteClaude', cfg.autoRewriteClaude)
    } catch {
      /* ignore if settings capability unavailable */
    }
  }

  let ownRows: WorkspaceInfo[] = []
  const pairedRows = new Map<string, WorkspaceInfo[]>()
  /** Why a list is not complete: `` for Orca's own list, else by server id. */
  const listErrors = new Map<string, string>()

  /** Returns whether the list changed. */
  const mergeWorkspaces = (): boolean => {
    const paired = [...pairedRows.values()].flat()
    workspacesById.clear()
    for (const w of [...ownRows, ...paired]) workspacesById.set(w.id, w)
    // Orca's own list can have a paired workspace too, also under another id. Tasks carry the server's id, so priority
    // on the other row does nothing.
    const own = ownRows.filter((w) => !paired.some((p) => p.id === w.id || (p.hostId === w.hostId && p.path === w.path)))
    workspaceList = [...own, ...paired]
    const nextSig = JSON.stringify([workspaceList, [...listErrors]])
    const changed = nextSig !== workspaceSig
    workspaceSig = nextSig
    return changed
  }

  const refreshWorkspaces = async (): Promise<boolean> => {
    try {
      if (!orca.host.has('workspace.list')) return false
      const res = await orca.host.call('workspace.list')
      ownRows = res.workspaces.map((w) => {
        // Orca 1.4.317 sends `project`; the bundled typings are older.
        const project = (w as { project?: string | null }).project?.trim() || null
        return {
          id: w.id,
          name: workspaceLabel(w.name, project),
          project,
          path: w.path,
          branch: w.branch,
          hostId: workspaceHostId(w.hostId, w.path),
        }
      })
      listErrors.delete('')
    } catch (err) {
      listErrors.set('', `Orca gave no list: ${err instanceof Error ? err.message : String(err)}`)
    }
    return mergeWorkspaces()
  }

  let pairedAt = 0
  let pairedInFlight: Promise<void> | null = null
  /** A server that does not answer keeps its last rows. */
  const refreshPaired = (): Promise<void> => {
    pairedAt = Date.now()
    return (pairedInFlight ??= (async () => {
      const publish = () => {
        if (mergeWorkspaces()) broadcast(false)
      }
      try {
        const servers = await readPairedWorkspaces(paths.home, (server, rows, error) => {
          if (rows) pairedRows.set(server.id, rows)
          if (error) listErrors.set(server.id, `${server.name}: ${error}`)
          else listErrors.delete(server.id)
          publish()
        })
        const ids = new Set(servers.map((s) => s.id))
        for (const id of pairedRows.keys()) if (!ids.has(id)) pairedRows.delete(id)
        for (const id of listErrors.keys()) if (id && !ids.has(id)) listErrors.delete(id)
      } catch (err) {
        listErrors.set('servers', `Orca servers: ${err instanceof Error ? err.message : String(err)}`)
      }
      publish()
    })().finally(() => {
      pairedInFlight = null
    }))
  }

  const resolveWorkspace = (
    hostId: string,
    cwd: string | null,
    opts?: { workspaceId?: string | null; command?: string | null },
  ) => {
    const ws = findWorkspace(workspaceList, hostId, cwd, opts)
    return { workspaceId: ws?.id ?? null, workspaceName: ws?.name ?? null, branch: ws?.branch ?? null }
  }

  const buildInstallState = (): InstallState => {
    const cliEntry = resolveCliEntry()
    const bin = launcherPath(paths.binDir)
    return {
      launcher: checkLauncher(paths, cliEntry),
      skill: checkSkill(paths),
      hooks: ALL_HOOK_AGENTS.map((a) => inspectHook(paths.home, a, bin)),
      cliBundleExists: existsSync(CLI_BUNDLE),
      brokerUrl: broker?.url ?? null,
      brokerPort: broker?.port ?? 0,
    }
  }

  const toJsonSafe = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

  const buildPanelState = (sampleLocalCpu = false): PanelStatePayload => {
    const status = broker!.status({ sampleLocalCpu })
    return toJsonSafe({
      status,
      config,
      capacity: summarizeCapacity(status, config),
      workspaces: workspaceList.map(({ id, name, project }) => ({ id, name, project })),
      workspaceErrors: [...listErrors.values()],
      install: buildInstallState(),
      note: lastNote,
    })
  }

  const updateStatusBar = (payload: PanelStatePayload) => {
    if (!orca.host.has('statusBar.update')) return
    const { queues, machine, hostScope, hosts } = payload.status
    const holders = queues.flatMap((q) => q.holders)
    const busy = holders.length
    const slots = Math.max(
      payload.config.lanes.reduce((n, l) => n + l.slots, 0),
      queues.reduce((n, q) => n + q.slots, 0),
      busy,
    )
    const waiting = queues.reduce((n, q) => n + q.waiters.length, 0)
    const stalled = holders.some((h) => h.stalled)
    const overloaded =
      machine.cpuPct !== null && machine.cpuPct !== undefined
        ? machine.cpuPct >= 85
        : machine.load1 > machine.cores * 1.5
    const freeRam = formatMemShort(machine.memAvailKb)
    const hostCpuLabel = formatHostCpuShort(machine)

    const hasCpu = holders.some((h) => h.cpuPct !== null)
    const totalCpu = holders.reduce((n, h) => n + (h.cpuPct ?? 0), 0)
    const totalMemKb = holders.reduce((n, h) => n + (h.memKb ?? 0), 0)
    const totalMem = totalMemKb > 0 ? formatMemShort(totalMemKb) : null

    const scopeLabel = hostScope === 'shared' ? 'all hosts' : hostScope === 'grouped' ? 'host groups' : 'per-host'
    let text: string
    if (busy + waiting === 0) {
      text = `Queue idle · ${hostCpuLabel}${freeRam ? ` · ${freeRam} free` : ''}`
    } else {
      const resParts = [hasCpu ? `${Math.round(totalCpu)}% CPU` : null, totalMem].filter(Boolean)
      const resSuffix = resParts.length > 0 ? ` · ${resParts.join(' · ')}` : ''
      const base = stalled
        ? `Queue stalled (${busy}/${slots})`
        : `Queue ${busy}/${slots}${waiting > 0 ? ` +${waiting}` : ''}`
      text = `${base}${resSuffix}`
    }
    if (text.length > 64) text = `${text.slice(0, 61)}...`

    const tone = stalled || overloaded ? 'warning' : busy + waiting > 0 ? 'accent' : 'neutral'
    const connectedSsh = hosts.filter((h) => h.kind === 'ssh' && h.connected).length
    const waiters = queues.flatMap((q) => q.waiters)
    const hostLine =
      machine.cpuPct !== null && machine.cpuPct !== undefined
        ? `CPU ${machine.cpuPct}% (${machine.cores} cores)${freeRam ? ` · ${freeRam} free` : ''}`
        : `Load ${machine.load1.toFixed(1)}/${machine.cores}${freeRam ? ` · ${freeRam} free` : ''}`

    let tooltip: string
    if (busy + waiting === 0) {
      const laneSummary = payload.config.lanes.map((l) => `${l.id} (0/${l.slots})`).join(', ')
      tooltip = [
        `Command Queue · Idle (${scopeLabel}, ${connectedSsh} SSH)`,
        hostLine,
        laneSummary ? `Lanes: ${laneSummary}` : null,
      ]
        .filter(Boolean)
        .join('\n')
    } else {
      const runLines = holders.slice(0, 3).map((h) => {
        const res = [h.cpuPct !== null ? `${h.cpuPct}% CPU` : null, formatMemShort(h.memKb)].filter(Boolean).join(', ')
        const title = h.matchedCommand?.trim() || unwrapShortCommand(h.command)
        return `• ${title}${res ? ` (${res})` : ''}${h.stalled ? ' [stalled]' : ''}`
      })
      const head = `Command Queue · ${busy}/${slots} active${waiting > 0 ? `, ${waiting} queued` : ''}`
      const nextLine =
        waiters.length > 0
          ? `Up next: ${waiters.slice(0, 2).map((w) => w.matchedCommand?.trim() || unwrapShortCommand(w.command)).join(', ')}`
          : null
      tooltip = [head, hostLine, ...runLines, nextLine].filter(Boolean).join('\n')
    }
    if (tooltip.length > 256) tooltip = `${tooltip.slice(0, 253)}...`

    void orca.host.call('statusBar.update', { id: 'queue-status', text, tone, tooltip, visible: true }).catch(() => undefined)
  }

  let cachedPluginKey: string | null = null
  let pendingFocusTab: 'queue' | 'priority' | 'hosts' | 'settings' | null = null

  const openQueuePanel = async (): Promise<void> => {
    // If the Orca CLI is installed, `orca plugin open` switches directly to the Command Queue panel
    const orcaBin = findOrcaCli()
    if (!orcaBin) return
    const env = buildOrcaCliEnv()
    if (!cachedPluginKey) {
      try {
        const { stdout } = await execFileAsync(orcaBin, ['plugin', 'list', '--json'], { timeout: 2500, env })
        cachedPluginKey = extractPluginKeyFromListJson(stdout)
      } catch (err) {
        orca.log(`plugin list lookup skipped (${orcaBin}): ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    const keysToTry = cachedPluginKey ? [cachedPluginKey] : ['local.command-queue', 'command-queue']
    for (const key of keysToTry) {
      for (const args of [
        ['plugin', 'open', key, '--panel', 'queue'],
        ['plugin', 'open', key],
      ]) {
        try {
          await execFileAsync(orcaBin, args, { timeout: 3000, env })
          cachedPluginKey = key
          return
        } catch {
          /* try next variant */
        }
      }
    }
  }

  const broadcast = (sampleLocalCpu = false) => {
    if (!broker) return
    const payload = buildPanelState(sampleLocalCpu)
    updateStatusBar(payload)
    try {
      orca.panels.post('state.updated', payload)
    } catch {
      /* no panels open */
    }
  }

  const scheduleBroadcast = () => {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      broadcast(false)
    }, 150)
  }

  tunnels = createSshTunnelManager(
    () => scheduleBroadcast(),
    (host, allocatedPort) => {
      if (!broker) return
      // Ask for the same port after a restart: running CLIs keep calling it.
      if (config.sshHosts.some((h) => h.id === host.id && h.remotePort !== allocatedPort)) {
        config = writeConfig(paths.config, {
          ...config,
          sshHosts: config.sshHosts.map((h) => (h.id === host.id ? { ...h, remotePort: allocatedPort } : h)),
        })
      }
      void writeRemoteBrokerFile({
        sshTarget: host.sshTarget,
        brokerUrl: `http://127.0.0.1:${allocatedPort}`,
        brokerToken: broker.token,
        hostId: host.id,
        hostName: host.name,
      }).catch(() => undefined)
    },
  )

  hostMetrics = createHostMetricsReader(CLI_BUNDLE, () => scheduleBroadcast())
  let askedOrcaAt = 0
  let orcaSaid = { at: 0, connected: new Set<string>() }
  // A connection can start a devcontainer that the user stopped, so open one only on a sign of life after the last one
  // ended: the host's own CLI called, its tunnel is up, or Orca says that it is connected.
  const syncHostMetrics = async () => {
    const metrics = hostMetrics
    if (!metrics || !broker) return
    const wanted = () => config.sshHosts.filter((h) => h.enabled && h.remoteSetupAt && h.sshTarget.trim())
    if (wanted().some((h) => !metrics.isOpen(h.id)) && Date.now() - askedOrcaAt > ASK_ORCA_MS) {
      const at = (askedOrcaAt = Date.now())
      const { hosts: rows } = await discoverOrcaHosts({ home: paths.home })
      const up = rows.filter((r) => r.kind === 'ssh' && r.connected === true)
      orcaSaid = { at, connected: new Set(up.map((r) => normalizeSshHostId(r.id))) }
      // The user can turn a host or the plugin off during this wait.
      if (hostMetrics !== metrics || !broker) return
    }
    const tunnelStates = tunnels?.statuses()
    metrics.sync(
      wanted().filter((h) => {
        const endedAt = metrics.endedAt(h.id)
        return (
          metrics.isOpen(h.id) ||
          tunnelStates?.get(h.id)?.state === 'connected' ||
          broker!.contactAt(h.id) > endedAt ||
          (orcaSaid.at > endedAt && orcaSaid.connected.has(normalizeSshHostId(h.id)))
        )
      }),
    )
  }

  const directHostErrors = new Map<string, string>()
  const reconcilingDirect = new Set<string>()

  broker = createQueueBroker({
    getConfig: () => config,
    setConfig: (next) => {
      config = writeConfig(paths.config, next)
      tunnels?.sync(config.sshHosts, broker?.port ?? 0)
      void pushToOrcaSettings(config)
    },
    stateDir: paths.stateDir,
    brokerFile: paths.broker,
    launcherPath: () => launcherPath(paths.binDir).replace(/\\/g, '/'),
    resolveWorkspace,
    getExternalHosts: () =>
      (tunnels?.hostSnapshots(config.sshHosts) ?? []).map((bare) => {
        const read = hostMetrics?.reading(bare.hostId)
        const snap = read ? { ...bare, machine: read.machine, lastSeenAt: read.at } : bare
        if (snap.connectionMode !== 'direct') return snap
        const err = directHostErrors.get(snap.hostId)
        if (!err) return snap
        return { ...snap, connected: false, tunnelState: 'error', tunnelError: err }
      }),
    onChange: scheduleBroadcast,
  })

  await syncFromOrcaSettings()
  await refreshWorkspaces()
  const brokerInfo = await broker.start()
  orca.log(`Command Queue broker listening on ${brokerInfo.url} (scope=${config.hostScope})`)
  tunnels.sync(config.sshHosts, broker.port)

  const ensureBrokerReachableForDirect = async (): Promise<void> => {
    if (config.brokerBind !== '127.0.0.1') return
    config = writeConfig(paths.config, { ...config, brokerBind: '0.0.0.0' })
    await broker!.stop()
    await broker!.start()
    tunnels?.sync(config.sshHosts, broker!.port)
  }

  /**
   * Re-probes and updates remote `broker.json` for direct-mode SSH hosts whenever the broker port
   * or host LAN IP changes (or on explicit refresh), falling back to a dynamic SSH tunnel in `auto` mode.
   */
  const reconcileDirectSshHosts = async (opts?: { force?: boolean }): Promise<void> => {
    if (!broker || !tunnels) return
    const candidates = config.sshHosts.filter(
      (h) =>
        hostUsesDirectConnection(h) &&
        h.enabled &&
        Boolean(h.remoteSetupAt) &&
        h.sshTarget.trim().length > 0 &&
        !reconcilingDirect.has(h.id) &&
        (opts?.force || isDirectUrlStale(h.directUrl, broker!.port) || directHostErrors.has(h.id)),
    )
    if (candidates.length === 0) return

    await ensureBrokerReachableForDirect()
    for (const host of candidates) {
      reconcilingDirect.add(host.id)
      try {
        const urls = collectDirectBrokerUrls(broker.port, { preferredUrl: host.directUrl })
        const res = await probeAndWriteRemoteBroker({
          sshTarget: host.sshTarget,
          candidateDirectUrls: urls,
          brokerToken: broker.token,
          hostId: host.id,
          hostName: host.name,
        })
        if (!res.ok) {
          directHostErrors.set(host.id, res.error ?? 'SSH broker sync failed')
          orca.log(`direct host sync failed for ${host.name}: ${res.error ?? 'unknown error'}`)
          scheduleBroadcast()
          continue
        }
        if (res.directUrl) {
          directHostErrors.delete(host.id)
          if (res.directUrl !== host.directUrl) {
            config = writeConfig(paths.config, {
              ...config,
              sshHosts: config.sshHosts.map((h) => (h.id === host.id ? { ...h, directUrl: res.directUrl! } : h)),
            })
            orca.log(`updated direct broker URL for ${host.name} -> ${res.directUrl}`)
          }
          scheduleBroadcast()
        } else if (host.connectionMode === 'direct') {
          directHostErrors.set(
            host.id,
            `Direct broker port ${broker.port} is unreachable from ${host.name}. Switch to Auto or Tunnel mode.`,
          )
          scheduleBroadcast()
        } else {
          // Auto mode: direct path is no longer reachable (e.g. network change) — switch seamlessly to dynamic SSH tunnel
          directHostErrors.delete(host.id)
          const { directUrl: _drop, ...rest } = host
          const updated: SshHostConfig = { ...rest, remotePort: 0, enabled: true }
          config = writeConfig(paths.config, {
            ...config,
            sshHosts: config.sshHosts.map((h) => (h.id === host.id ? updated : h)),
          })
          orca.log(`direct broker unreachable from ${host.name}; switching to dynamic SSH tunnel`)
          tunnels.connect(updated, broker.port)
          scheduleBroadcast()
        }
      } finally {
        reconcilingDirect.delete(host.id)
      }
    }
  }

  void reconcileDirectSshHosts()

  const deployAndConnectSshHost = async (
    host: SshHostConfig,
    opts: {
      installHooks: boolean | HookAgent[]
      removeHooks?: HookAgent[]
      connect?: boolean
    },
  ): Promise<{ ok: boolean; host?: SshHostConfig; directUrl?: string | null; error?: string }> => {
    const tryDirect = host.connectionMode !== 'tunnel'
    if (tryDirect) {
      await ensureBrokerReachableForDirect()
    }
    const candidateDirectUrls = tryDirect
      ? collectDirectBrokerUrls(broker!.port, { preferredUrl: host.directUrl })
      : []
    const res = await installOnSshHost({
      sshTarget: host.sshTarget,
      cliBundlePath: CLI_BUNDLE,
      remotePort: host.remotePort,
      brokerToken: broker!.token,
      hostId: host.id,
      hostName: host.name,
      installHooks: opts.installHooks,
      removeHooks: opts.removeHooks,
      candidateDirectUrls,
    })
    if (!res.ok) {
      return { ok: false, error: res.error ?? 'unknown error' }
    }
    if (host.connectionMode === 'direct' && !res.directUrl) {
      return {
        ok: false,
        error: `Direct connection failed from ${host.name} to broker port ${broker!.port}. Switch connection mode to Auto or Tunnel, or check host firewall.`,
      }
    }
    const nextPlatform: SshHostConfig['platform'] =
      res.platform === 'linux' || res.platform === 'darwin' || res.platform === 'win32' ? res.platform : host.platform
    const addedHooks: HookAgent[] =
      opts.installHooks === true
        ? [...ALL_HOOK_AGENTS]
        : Array.isArray(opts.installHooks)
          ? opts.installHooks
          : []
    const removedSet = new Set(opts.removeHooks ?? [])
    const mergedHooks =
      res.installedHooks !== undefined
        ? res.installedHooks
        : Array.from(new Set([...(host.installedHooks ?? []).filter((a) => !removedSet.has(a)), ...addedHooks]))
    const nextRemoteHome = res.home ?? host.remoteHome
    const { directUrl: _prevDirect, installedHooks: _prevHooks, ...hostWithoutDirect } = host
    const updated: SshHostConfig = {
      ...hostWithoutDirect,
      enabled: opts.connect !== false ? true : host.enabled,
      remoteSetupAt: Date.now(),
      ...(res.directUrl ? { directUrl: res.directUrl } : {}),
      ...(mergedHooks.length > 0 ? { installedHooks: mergedHooks } : {}),
      ...(nextPlatform ? { platform: nextPlatform } : {}),
      ...(nextRemoteHome ? { remoteHome: nextRemoteHome } : {}),
    }
    config = writeConfig(paths.config, {
      ...config,
      sshHosts: config.sshHosts.map((h) => (h.id === host.id ? updated : h)),
    })
    if (res.directUrl) {
      directHostErrors.delete(host.id)
      tunnels!.disconnect(host.id)
    } else if (opts.connect !== false) {
      directHostErrors.delete(host.id)
      tunnels!.connect(updated, broker!.port)
    }
    return { ok: true, host: updated, directUrl: res.directUrl ?? null }
  }

  let discoveryInFlight: Promise<{
    added: number
    updated: number
    totalCandidates: number
    cliError: string | null
    orcaBin: string
  }> | null = null

  const discoverAndMergeSshHosts = async (opts?: { includeIgnored?: boolean }) => {
    if (discoveryInFlight) {
      if (!opts?.includeIgnored) return discoveryInFlight
      await discoveryInFlight.catch(() => undefined)
    }
    discoveryInFlight = (async () => {
      await refreshWorkspaces()
      const cliResult = await discoverOrcaHosts({ home: paths.home })
      if (cliResult.error) {
        orca.log(`ssh.discover CLI (${cliResult.orcaBin}): ${cliResult.error}`)
      }
      const sshConfigEntries = readUserSshConfig(paths.home)
      const findSshTarget = (label: string, bareId: string): string => {
        const lowerLabel = label.toLowerCase()
        const lowerId = bareId.toLowerCase()
        const matched = sshConfigEntries.find(
          (e) =>
            e.alias.toLowerCase() === lowerLabel ||
            e.alias.toLowerCase() === lowerId ||
            e.hostName?.toLowerCase() === lowerLabel,
        )
        if (matched) return matched.alias
        if (label && !/\s/.test(label)) return label
        return bareId || label
      }

      // Collect candidates from (1) `orca host list --json` and (2) Orca IPC (`workspace.list` + `project.list`)
      type Candidate = { id: string; bareId: string; name: string; platform?: SshHostConfig['platform'] }
      const candidates = new Map<string, Candidate>()
      const workspaceHostIds = new Set<string>()

      for (const ws of workspaceList) {
        if (!ws.hostId.startsWith('ssh:')) continue
        workspaceHostIds.add(ws.hostId)
      }

      for (const row of cliResult.hosts) {
        if (row.kind !== 'ssh') continue
        const id = normalizeSshHostId(row.id)
        const bareId = id.slice('ssh:'.length)
        const name = row.name || bareId
        const sshTarget = findSshTarget(name, bareId)
        // Skip Git-only SSH aliases (github.com, gitlab.com, etc.) unless an Orca workspace actually uses them
        if (!workspaceHostIds.has(id) && (isGitRemoteSshAlias(name) || isGitRemoteSshAlias(sshTarget))) {
          continue
        }
        const platform: SshHostConfig['platform'] =
          row.platform === 'linux' || row.platform === 'darwin' || row.platform === 'win32' ? row.platform : 'unknown'
        candidates.set(id, { id, bareId, name, platform })
      }

      for (const ws of workspaceList) {
        if (!ws.hostId.startsWith('ssh:')) continue
        const id = ws.hostId
        if (!candidates.has(id)) {
          const bareId = id.slice('ssh:'.length)
          candidates.set(id, { id, bareId, name: bareId, platform: 'unknown' })
        }
      }

      try {
        if (orca.host.has('project.list')) {
          const projRes = await (orca.host.call as (m: string) => Promise<{ projects?: { hostId?: string | null }[] }>)(
            'project.list',
          )
          for (const p of projRes?.projects ?? []) {
            if (typeof p.hostId === 'string' && p.hostId.startsWith('ssh:') && !candidates.has(p.hostId)) {
              const bareId = p.hostId.slice('ssh:'.length)
              if (isGitRemoteSshAlias(bareId)) continue
              candidates.set(p.hostId, { id: p.hostId, bareId, name: bareId, platform: 'unknown' })
            }
          }
        }
      } catch {
        /* project.list unavailable on older Orca */
      }

      let added = 0
      let updated = 0
      let pruned = 0
      const ignored = new Set(opts?.includeIgnored ? [] : (config.ignoredSshHostIds ?? []))
      // Prune previously auto-discovered, unconfigured Git remote aliases (e.g. github.com) automatically
      const nextHosts = config.sshHosts.filter((h) => {
        const isUnconfiguredGit =
          !h.remoteSetupAt &&
          !h.enabled &&
          !workspaceHostIds.has(h.id) &&
          (isGitRemoteSshAlias(h.name) || isGitRemoteSshAlias(h.sshTarget))
        if (isUnconfiguredGit) {
          pruned += 1
          return false
        }
        return true
      })

      for (const c of candidates.values()) {
        if (ignored.has(c.id)) continue
        // Match either normalized `ssh:<id>` or legacy bare `<id>`
        const existingIdx = nextHosts.findIndex((h) => h.id === c.id || h.id === c.bareId)
        if (existingIdx >= 0) {
          const existing = nextHosts[existingIdx]!
          if (existing.id !== c.id || (c.platform && c.platform !== 'unknown' && existing.platform !== c.platform)) {
            nextHosts[existingIdx] = {
              ...existing,
              id: c.id,
              ...(c.platform && c.platform !== 'unknown' ? { platform: c.platform } : {}),
            }
            updated += 1
          }
          continue
        }
        nextHosts.push({
          id: c.id,
          name: c.name,
          sshTarget: findSshTarget(c.name, c.bareId),
          remotePort: 0,
          connectionMode: 'auto',
          enabled: false,
          platform: c.platform ?? 'unknown',
        })
        added += 1
      }

      if (added > 0 || updated > 0 || pruned > 0) {
        config = writeConfig(paths.config, {
          ...config,
          sshHosts: nextHosts,
          ...(opts?.includeIgnored ? { ignoredSshHostIds: [] } : {}),
        })
      }

      return { added, updated, totalCandidates: candidates.size, cliError: cliResult.error, orcaBin: cliResult.orcaBin }
    })().finally(() => {
      discoveryInFlight = null
    })
    return discoveryInFlight
  }

  // Non-blocking auto-discovery on activation so Orca SSH hosts show up immediately without manual discovery.
  void discoverAndMergeSshHosts()
    .then((res) => {
      if (res.added > 0 || res.updated > 0) broadcast(false)
    })
    .catch(() => undefined)

  // Watch Orca settings changes
  disposables.push(
    orca.settings.onDidChange(() => {
      void syncFromOrcaSettings().then(() => {
        tunnels?.sync(config.sshHosts, broker?.port ?? 0)
        broadcast(false)
      })
    }),
  )

  const setPriority = (workspaceId: string, prioritized: boolean) => {
    const others = config.priorityWorkspaces.filter((p) => p.id !== workspaceId)
    if (!prioritized && others.length === config.priorityWorkspaces.length) return
    const name = workspacesById.get(workspaceId)?.name ?? workspaceId
    config = writeConfig(paths.config, {
      ...config,
      priorityWorkspaces: prioritized ? [...others, { id: workspaceId, name }] : others,
    })
  }

  // Watch workspace events so worktree/branch labels and newly connected SSH hosts stay current
  for (const evt of ['workspace.created', 'workspace.removed', 'workspace.changed'] as const) {
    disposables.push(
      orca.events.on(evt, (payload) => {
        if (evt === 'workspace.removed') {
          // Only a removal takes priority away: a workspace also leaves the list when its host disconnects.
          const { workspaceId, workspaceListId } = payload as { workspaceId: string; workspaceListId?: string }
          setPriority(workspaceListId ?? workspaceId, false)
        }
        if (evt === 'workspace.created') {
          void discoverAndMergeSshHosts().then((res) => {
            if (res.added > 0 || res.updated > 0) broadcast(false)
          })
        }
        void refreshWorkspaces().then((changed) => {
          if (changed) broadcast(false)
        })
      }),
    )
  }

  // Inject host identity & broker coordinates when Orca launches an agent (local OR SSH)
  disposables.push(
    orca.hooks.on('agent.launch.before', (event, next) => {
      const ws = event.workspaceId ? workspacesById.get(event.workspaceId) : undefined
      const hostId = ws?.hostId || 'local'
      const sshCfg = hostId !== 'local' ? config.sshHosts.find((h) => h.id === hostId) : undefined
      const hostName = sshCfg?.name ?? (hostId === 'local' ? os.hostname() : hostId)
      let url: string | undefined
      if (sshCfg) {
        if (hostUsesDirectConnection(sshCfg) && sshCfg.directUrl) {
          url = sshCfg.directUrl
        } else {
          const tunnelPort = tunnels?.activePort(sshCfg.id) ?? (sshCfg.remotePort > 0 ? sshCfg.remotePort : null)
          url = tunnelPort ? `http://127.0.0.1:${tunnelPort}` : undefined
        }
      } else {
        url = broker?.url
      }
      if (!broker) return next(event)
      // Only the host's own broker.json knows the way from a paired server to this computer. A workspace that is in no
      // list can be on such a server, and this computer has its own broker.json too.
      if (event.workspaceId && (!ws || hostId.startsWith('runtime:'))) {
        return next({ ...event, env: { ...event.env, COMMAND_QUEUE_WORKSPACE_ID: event.workspaceId } })
      }
      return next({
        ...event,
        env: {
          ...event.env,
          COMMAND_QUEUE_HOST_ID: hostId,
          COMMAND_QUEUE_HOST_NAME: hostName,
          ...(event.workspaceId ? { COMMAND_QUEUE_WORKSPACE_ID: event.workspaceId } : {}),
          ...(url ? { COMMAND_QUEUE_BROKER_URL: url } : {}),
          COMMAND_QUEUE_BROKER_TOKEN: broker.token,
          COMMAND_QUEUE_SCOPE: config.hostScope,
        },
      })
    }),
  )

  // Native Claude Code tool interception inside Orca (no edits to ~/.claude/settings.json required!)
  disposables.push(
    orca.hooks.on('agent.tool.before', (event, next) => {
      if (event.tool !== 'Bash' && event.tool !== 'PowerShell') return next(event)
      const inputObj = event.input && typeof event.input === 'object' && !Array.isArray(event.input)
        ? (event.input as Record<string, unknown>)
        : null
      const command = typeof inputObj?.command === 'string' ? inputObj.command : null
      if (!command || !broker) return next(event)

      // Anti-laundering guard: reject malformed or nested queue calls
      const typed = typedQueued(command)
      if (typed && 'error' in typed) {
        return { deny: `[command-queue] cannot inspect queued command (${typed.error}). Run the plain command instead.` }
      }

      const ws = event.workspaceId ? workspacesById.get(event.workspaceId) : undefined
      // The server's own hook decides, because only that knows its host id and launcher.
      if (ws?.hostId.startsWith('runtime:')) return next(event)
      const decision = broker.decide({
        command,
        background: inputObj?.run_in_background === true,
        cwd: ws?.path,
        hostId: ws?.hostId || 'local',
        powershell: event.tool === 'PowerShell',
      })
      if (decision.deny) return { deny: decision.deny }
      if (decision.command) {
        if (config.autoRewriteClaude) {
          return next({
            ...event,
            input: { ...inputObj, command: decision.command },
          })
        }
        return { deny: decision.suggest ?? `Run this heavy command through the queue: ${decision.command}` }
      }
      return next(event)
    }),
  )

  // Commands
  disposables.push(
    orca.commands.register('command-queue.open', async () => {
      pendingFocusTab = 'queue'
      await refreshWorkspaces()
      const payload = buildPanelState(true)
      updateStatusBar(payload)
      try {
        orca.panels.post('state.updated', payload)
        orca.panels.post('panel.focus', { tab: 'queue' })
      } catch {
        /* panel not yet mounted; state.get will consume pendingFocusTab on mount */
      }
      await openQueuePanel()
      return formatQueueSummary(payload)
    }),
  )

  disposables.push(
    orca.commands.register('command-queue.refresh', async () => {
      await refreshWorkspaces()
      broadcast(true)
      return formatQueueSummary(buildPanelState(false))
    }),
  )

  disposables.push(
    orca.commands.register('command-queue.toggle-scope', async () => {
      const order: HostScope[] = ['per-host', 'grouped', 'shared']
      const nextScope = order[(order.indexOf(config.hostScope) + 1) % order.length]!
      broker?.setHostScope(nextScope)
      const label =
        nextScope === 'shared'
          ? 'Across all hosts (shared)'
          : nextScope === 'grouped'
            ? 'Host groups'
            : 'Per host'
      lastNote = `Switched queue scope to ${label}.`
      broadcast(false)
      return lastNote
    }),
  )

  // Panel RPC handlers
  disposables.push(
    orca.panels.handle('state.get', () => {
      if (Date.now() - pairedAt > ASK_ORCA_MS) void refreshPaired()
      const state = buildPanelState(false)
      if (pendingFocusTab) {
        state.focusTab = pendingFocusTab
        pendingFocusTab = null
      }
      return state
    }),
    orca.panels.handle('state.refresh', async () => {
      void refreshPaired()
      await refreshWorkspaces()
      void reconcileDirectSshHosts()
      const payload = buildPanelState(true)
      updateStatusBar(payload)
      return payload
    }),
    orca.panels.handle('scope.set', ({ hostScope }): ActionResult => {
      const valid: HostScope = hostScope === 'shared' ? 'shared' : hostScope === 'grouped' ? 'grouped' : 'per-host'
      broker!.setHostScope(valid)
      const label = valid === 'shared' ? 'Across all hosts (shared)' : valid === 'grouped' ? 'Host groups' : 'Per host'
      lastNote = `Queue scope set to ${label}.`
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('queue.stop', ({ hostId, queue, slot, expectedPid, expectedCommand, source }): ActionResult => {
      const res =
        source === 'broker'
          ? broker!.stopHolder({ hostId, queue, slot, expectedPid, expectedCommand })
          : stopLocalSlot(paths.stateDir, queue, slot, { expectedPid, expectedCommand })
      const note = 'note' in res ? res.note : undefined
      lastNote = res.ok ? (note ?? `Stopped ${queue} slot ${slot}`) : `Stop refused: ${res.reason ?? 'unknown error'}`
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: res.ok, message: lastNote, state }
    }),
    orca.panels.handle('queue.move', ({ ticket, where, source }): ActionResult => {
      const res = source === 'broker' ? broker!.moveWaiter(ticket, where) : moveLocalTicket(paths.stateDir, ticket, where)
      lastNote = null
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: res.ok, ...(res.ok ? {} : { message: `Move refused: ${res.reason ?? 'unknown error'}` }), state }
    }),
    orca.panels.handle('queue.cancel', ({ ticket, source }): ActionResult => {
      const res = source === 'broker' ? broker!.cancelWaiter(ticket) : cancelLocalTicket(paths.stateDir, ticket)
      lastNote = null
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: res.ok, ...(res.ok ? {} : { message: `Not removed: ${res.reason ?? 'the command did not stop'}.` }), state }
    }),
    orca.panels.handle('priority.set', ({ workspaceId, prioritized }): ActionResult => {
      if (prioritized && !workspacesById.has(workspaceId)) {
        return { ok: false, message: 'Orca does not list this workspace now.', state: buildPanelState(false) }
      }
      setPriority(workspaceId, prioritized)
      lastNote = null
      return { ok: true, state: buildPanelState(false) }
    }),
    orca.panels.handle('config.save', async (input): Promise<ActionResult> => {
      const prevBind = config.brokerBind
      const prevPort = config.brokerPort
      config = writeConfig(
        paths.config,
        normalizeConfig({
          ...config,
          hostScope: input.hostScope,
          minFreeMb: input.minFreeMb,
          stallMinutes: input.stallMinutes,
          timeoutMinutes: input.timeoutMinutes,
          autoRewriteClaude: input.autoRewriteClaude,
          brokerBind: input.brokerBind,
          brokerPort: input.brokerPort,
        }),
      )
      await pushToOrcaSettings(config)
      if (config.brokerBind !== prevBind || config.brokerPort !== prevPort) {
        await broker!.stop()
        await broker!.start()
        void reconcileDirectSshHosts({ force: true })
      }
      tunnels!.sync(config.sshHosts, broker!.port)
      lastNote = 'Settings saved.'
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('lane.save', async ({ lane }): Promise<ActionResult> => {
      if (!validQueueName(lane.id)) {
        return { ok: false, message: `Invalid lane name "${lane.id}" (use letters, digits, _ or -).`, state: buildPanelState(false) }
      }
      const exists = config.lanes.some((l) => l.id === lane.id)
      const nextLanes = exists
        ? config.lanes.map((l) => (l.id === lane.id ? lane : l))
        : [...config.lanes, lane]
      config = writeConfig(paths.config, { ...config, lanes: nextLanes })
      await pushToOrcaSettings(config)
      lastNote = exists ? `Updated lane "${lane.id}" (${lane.slots} slot${lane.slots === 1 ? '' : 's'}).` : `Created lane "${lane.id}" (${lane.slots} slot${lane.slots === 1 ? '' : 's'}).`
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('lane.remove', ({ laneId }): ActionResult => {
      const target = config.lanes.find((l) => l.id === laneId)
      if (!target) return { ok: false, message: `Unknown lane "${laneId}".`, state: buildPanelState(false) }
      if (target.builtin) {
        return { ok: false, message: `Built-in lane "${laneId}" cannot be deleted (you can still edit its slots and commands).`, state: buildPanelState(false) }
      }
      config = writeConfig(paths.config, { ...config, lanes: config.lanes.filter((l) => l.id !== laneId) })
      lastNote = `Removed lane "${laneId}".`
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('lane.addCommand', ({ laneId, command }): ActionResult => {
      const clean = command.trim().replace(/\s+/g, ' ')
      if (!clean) return { ok: false, message: 'Enter a command prefix to add.', state: buildPanelState(false) }
      const target = config.lanes.find((l) => l.id === laneId)
      if (!target) return { ok: false, message: `Unknown lane "${laneId}".`, state: buildPanelState(false) }
      const nextLanes = config.lanes.map((l) =>
        l.id === laneId ? { ...l, commands: l.commands.includes(clean) ? l.commands : [...l.commands, clean] } : l,
      )
      config = writeConfig(paths.config, { ...config, lanes: nextLanes })
      lastNote = `Routed "${clean}" → lane "${laneId}".`
      const state = buildPanelState(false)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('lane.removeCommand', ({ laneId, command }): ActionResult => {
      const nextLanes = config.lanes.map((l) =>
        l.id === laneId ? { ...l, commands: l.commands.filter((c) => c !== command) } : l,
      )
      config = writeConfig(paths.config, { ...config, lanes: nextLanes })
      lastNote = `Removed "${command}" from lane "${laneId}".`
      const state = buildPanelState(false)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('light.add', ({ command }): ActionResult => {
      const clean = command.trim().replace(/\s+/g, ' ')
      if (!clean) return { ok: false, message: 'Enter a command prefix to exempt.', state: buildPanelState(false) }
      const nextLight = config.lightCommands.includes(clean) ? config.lightCommands : [...config.lightCommands, clean]
      config = writeConfig(paths.config, { ...config, lightCommands: nextLight })
      lastNote = `Marked "${clean}" as light (never queued).`
      return { ok: true, message: lastNote, state: buildPanelState(false) }
    }),
    orca.panels.handle('light.remove', ({ command }): ActionResult => {
      config = writeConfig(paths.config, { ...config, lightCommands: config.lightCommands.filter((c) => c !== command) })
      lastNote = `Removed "${command}" from light exemptions.`
      return { ok: true, message: lastNote, state: buildPanelState(false) }
    }),
    orca.panels.handle('group.save', ({ group }): ActionResult => {
      if (!validQueueName(group.id)) {
        return { ok: false, message: `Invalid group id "${group.id}".`, state: buildPanelState(false) }
      }
      // A host belongs to at most one group; move any selected hosts out of other groups cleanly.
      const members = new Set(group.hostIds)
      const cleaned = config.hostGroups
        .filter((g) => g.id !== group.id)
        .map((g) => ({ ...g, hostIds: g.hostIds.filter((h) => !members.has(h)) }))
      cleaned.push(group)
      config = writeConfig(paths.config, { ...config, hostGroups: cleaned })
      lastNote = `Saved host group "${group.name}" (${group.hostIds.length} host${group.hostIds.length === 1 ? '' : 's'}).`
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('group.remove', ({ groupId }): ActionResult => {
      config = writeConfig(paths.config, { ...config, hostGroups: config.hostGroups.filter((g) => g.id !== groupId) })
      lastNote = `Removed host group "${groupId}".`
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('group.assignHost', ({ hostId, groupId }): ActionResult => {
      const nextGroups = config.hostGroups.map((g) => {
        const without = g.hostIds.filter((h) => h !== hostId)
        return g.id === groupId ? { ...g, hostIds: [...without, hostId] } : { ...g, hostIds: without }
      })
      config = writeConfig(paths.config, { ...config, hostGroups: nextGroups })
      const grp = groupId ? nextGroups.find((g) => g.id === groupId) : null
      lastNote = grp ? `Assigned ${hostId} to group "${grp.name}".` : `Unassigned ${hostId} (runs independently).`
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('ssh.discover', async (): Promise<ActionResult> => {
      const res = await discoverAndMergeSshHosts({ includeIgnored: true })
      if (res.totalCandidates === 0 && res.cliError) {
        lastNote = `Could not query Orca CLI (${res.orcaBin}): ${res.cliError}. No SSH workspaces were returned by Orca IPC either — you can still add SSH hosts manually below.`
        return { ok: false, message: lastNote, state: buildPanelState(false) }
      }

      lastNote =
        res.totalCandidates === 0
          ? 'No SSH targets found in Orca. Connect an SSH host in Orca or add any SSH host manually below.'
          : res.added > 0
            ? `Discovered ${res.added} new SSH host(s) from Orca. Click Setup & connect to wire them into Command Queue.`
            : res.updated > 0
              ? `Updated ${res.updated} existing SSH host(s) from Orca.`
              : `All ${res.totalCandidates} Orca SSH host(s) are already listed.`
      const state = buildPanelState(false)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('ssh.save', ({ host }): ActionResult => {
      const nextHosts = config.sshHosts.filter((h) => h.id !== host.id)
      nextHosts.push(host)
      const nextIgnored = (config.ignoredSshHostIds ?? []).filter((id) => id !== host.id)
      config = writeConfig(paths.config, { ...config, sshHosts: nextHosts, ignoredSshHostIds: nextIgnored })
      tunnels!.sync(config.sshHosts, broker!.port)
      lastNote = `Saved SSH host ${host.name}.`
      const state = buildPanelState(false)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('ssh.remove', ({ hostId }): ActionResult => {
      tunnels!.disconnect(hostId)
      const nextIgnored = Array.from(new Set([...(config.ignoredSshHostIds ?? []), hostId]))
      config = writeConfig(paths.config, {
        ...config,
        sshHosts: config.sshHosts.filter((h) => h.id !== hostId),
        ignoredSshHostIds: nextIgnored,
      })
      lastNote = `Removed SSH host ${hostId}.`
      const state = buildPanelState(false)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('ssh.connect', ({ hostId }): ActionResult => {
      const host = config.sshHosts.find((h) => h.id === hostId)
      if (!host) return { ok: false, message: `Unknown SSH host ${hostId}`, state: buildPanelState(false) }
      const updated: SshHostConfig = { ...host, enabled: true }
      config = writeConfig(paths.config, {
        ...config,
        sshHosts: config.sshHosts.map((h) => (h.id === hostId ? updated : h)),
      })
      if (hostUsesDirectConnection(updated)) {
        lastNote = `${updated.name} connects directly to ${updated.directUrl} (no SSH tunnel needed).`
        return { ok: true, message: lastNote, state: buildPanelState(false) }
      }
      tunnels!.connect(updated, broker!.port)
      lastNote = `Connecting dynamic reverse tunnel to ${updated.name} → local :${broker!.port}…`
      return { ok: true, message: lastNote, state: buildPanelState(false) }
    }),
    orca.panels.handle('ssh.disconnect', ({ hostId }): ActionResult => {
      const host = config.sshHosts.find((h) => h.id === hostId)
      if (host) {
        config = writeConfig(paths.config, {
          ...config,
          sshHosts: config.sshHosts.map((h) => (h.id === hostId ? { ...h, enabled: false } : h)),
        })
      }
      tunnels!.disconnect(hostId)
      lastNote = `Disconnected ${host?.name ?? hostId}.`
      return { ok: true, message: lastNote, state: buildPanelState(false) }
    }),
    orca.panels.handle('ssh.enable', async ({ hostId, hooks }): Promise<ActionResult> => {
      const host = config.sshHosts.find((h) => h.id === hostId)
      if (!host) return { ok: false, message: `Unknown SSH host ${hostId}`, state: buildPanelState(false) }
      const localBin = launcherPath(paths.binDir)
      const localInstalledHooks = ALL_HOOK_AGENTS.filter((a) => inspectHook(paths.home, a, localBin).installed)
      const hooksToInstall: HookAgent[] =
        hooks && hooks.length > 0
          ? hooks
          : localInstalledHooks.length > 0
            ? localInstalledHooks
            : [...ALL_HOOK_AGENTS]
      const res = await deployAndConnectSshHost(host, { installHooks: hooksToInstall, connect: true })
      if (!res.ok) {
        lastNote = `Setup failed on ${host.name}: ${res.error ?? 'unknown error'}`
        return { ok: false, message: lastNote, state: buildPanelState(false) }
      }
      lastNote = res.directUrl
        ? `Set up CLI + ${hooksToInstall.join(', ')} hook(s) on ${host.name} via direct connection (${res.directUrl}, no tunnel needed).`
        : `Set up CLI + ${hooksToInstall.join(', ')} hook(s) and connected dynamic SSH tunnel on ${host.name}.`
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: true, message: lastNote, state }
    }),
    orca.panels.handle('ssh.setup', async ({ hostId, installHooks }): Promise<ActionResult> => {
      const host = config.sshHosts.find((h) => h.id === hostId)
      if (!host) return { ok: false, message: `Unknown SSH host ${hostId}`, state: buildPanelState(false) }
      const res = await deployAndConnectSshHost(host, { installHooks, connect: host.enabled })
      lastNote = res.ok
        ? `Installed Command Queue CLI${installHooks ? ' & hooks' : ''} on ${host.name}${res.directUrl ? ` (direct: ${res.directUrl})` : ''}.`
        : `Remote setup failed on ${host.name}: ${res.error ?? 'unknown error'}`
      return { ok: res.ok, message: lastNote, state: buildPanelState(false) }
    }),
    orca.panels.handle('ssh.uninstall', async ({ hostId }): Promise<ActionResult> => {
      const host = config.sshHosts.find((h) => h.id === hostId)
      if (!host) return { ok: false, message: `Unknown SSH host ${hostId}`, state: buildPanelState(false) }
      tunnels!.disconnect(hostId)
      const res = await uninstallOnSshHost(host.sshTarget)
      if (res.ok) {
        config = writeConfig(paths.config, {
          ...config,
          sshHosts: config.sshHosts.map((h) => (h.id === hostId ? withoutRemoteSetup(h) : h)),
        })
      }
      lastNote = res.ok ? `Uninstalled Command Queue from ${host.name}.` : `Remote uninstall failed: ${res.error ?? 'unknown error'}`
      return { ok: res.ok, message: lastNote, state: buildPanelState(false) }
    }),
    orca.panels.handle('install.launcher', (): ActionResult => {
      try {
        const installed = installLauncher(paths, { cliPath: resolveCliEntry() })
        lastNote = `Installed launcher at ${installed}`
        return { ok: true, message: lastNote, state: buildPanelState(false) }
      } catch (err) {
        lastNote = `Launcher install failed: ${err instanceof Error ? err.message : String(err)}`
        return { ok: false, message: lastNote, state: buildPanelState(false) }
      }
    }),
    orca.panels.handle('install.skill', (): ActionResult => {
      try {
        installSkill(paths, SKILL_SOURCE)
        lastNote = `Installed command-queue skill into ${paths.skillDir}`
        return { ok: true, message: lastNote, state: buildPanelState(false) }
      } catch (err) {
        lastNote = `Skill install failed: ${err instanceof Error ? err.message : String(err)}`
        return { ok: false, message: lastNote, state: buildPanelState(false) }
      }
    }),
    orca.panels.handle('hooks.install', async ({ agent, target = 'active' }): Promise<ActionResult> => {
      const includeLocal = target === 'all' || target === 'active' || target === 'local'
      const targetSshHosts =
        target === 'local'
          ? []
          : target === 'active'
            ? config.sshHosts.filter((h) => h.sshTarget.trim().length > 0 && (Boolean(h.remoteSetupAt) || h.enabled))
            : target === 'all'
              ? config.sshHosts.filter((h) => h.sshTarget.trim().length > 0)
              : config.sshHosts.filter((h) => h.id === target)

      if (!includeLocal && targetSshHosts.length === 0) {
        lastNote = `Unknown SSH host "${target}".`
        return { ok: false, message: lastNote, state: buildPanelState(false) }
      }

      const succeeded: string[] = []
      const failed: string[] = []

      if (includeLocal) {
        try {
          const cli = resolveCliEntry()
          const bin = installLauncher(paths, { cliPath: cli })
          installHook(paths, agent as HookAgent, bin)
          succeeded.push('local')
        } catch (err) {
          failed.push(`local (${err instanceof Error ? err.message : String(err)})`)
        }
      }

      for (const host of targetSshHosts) {
        const res = await deployAndConnectSshHost(host, { installHooks: [agent], connect: true })
        if (!res.ok) {
          failed.push(`${host.name} (${res.error ?? 'SSH failed'})`)
          continue
        }
        succeeded.push(res.directUrl ? `${host.name} (direct)` : `${host.name} (tunnel)`)
      }

      if (failed.length === 0) {
        lastNote = `Installed ${agent} PreToolUse hook on ${succeeded.join(', ')}.`
      } else if (succeeded.length > 0) {
        lastNote = `Installed ${agent} hook on ${succeeded.join(', ')}. Failed on ${failed.join('; ')}.`
      } else {
        lastNote = `Hook install failed on ${failed.join('; ')}.`
      }
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: failed.length === 0, message: lastNote, state }
    }),
    orca.panels.handle('hooks.remove', async ({ agent, target = 'active' }): Promise<ActionResult> => {
      const includeLocal = target === 'all' || target === 'active' || target === 'local'
      const targetSshHosts =
        target === 'local'
          ? []
          : target === 'all' || target === 'active'
            ? config.sshHosts.filter(
                (h) => h.sshTarget.trim().length > 0 && (Boolean(h.remoteSetupAt) || h.installedHooks?.includes(agent)),
              )
            : config.sshHosts.filter((h) => h.id === target)

      if (!includeLocal && targetSshHosts.length === 0) {
        lastNote = `Unknown SSH host "${target}".`
        return { ok: false, message: lastNote, state: buildPanelState(false) }
      }

      const succeeded: string[] = []
      const failed: string[] = []

      if (includeLocal) {
        try {
          removeHook(paths, agent as HookAgent)
          succeeded.push('local')
        } catch (err) {
          failed.push(`local (${err instanceof Error ? err.message : String(err)})`)
        }
      }

      for (const host of targetSshHosts) {
        const res = await installOnSshHost({
          sshTarget: host.sshTarget,
          cliBundlePath: CLI_BUNDLE,
          remotePort: host.directUrl ? 0 : host.remotePort,
          brokerToken: broker!.token,
          hostId: host.id,
          hostName: host.name,
          installHooks: [],
          removeHooks: [agent],
        })
        if (!res.ok) {
          failed.push(`${host.name} (${res.error ?? 'SSH failed'})`)
          continue
        }
        const remaining = res.installedHooks ?? (host.installedHooks ?? []).filter((a) => a !== agent)
        const nextHome = res.home ?? host.remoteHome
        config = writeConfig(paths.config, {
          ...config,
          sshHosts: config.sshHosts.map((h) =>
            h.id === host.id
              ? {
                  ...h,
                  installedHooks: remaining,
                  ...(nextHome ? { remoteHome: nextHome } : {}),
                }
              : h,
          ),
        })
        succeeded.push(host.name)
      }

      if (failed.length === 0) {
        lastNote = `Removed ${agent} PreToolUse hook from ${succeeded.join(', ')}.`
      } else if (succeeded.length > 0) {
        lastNote = `Removed ${agent} hook from ${succeeded.join(', ')}. Failed on ${failed.join('; ')}.`
      } else {
        lastNote = `Hook removal failed on ${failed.join('; ')}.`
      }
      const state = buildPanelState(false)
      updateStatusBar(state)
      return { ok: failed.length === 0, message: lastNote, state }
    }),
    orca.panels.handle('uninstall.all', async (): Promise<ActionResult> => {
      const remote = config.sshHosts.filter((h) => h.remoteSetupAt || h.installedHooks?.length)
      // Local first: the emptied config and stopped tunnels keep sync and reconcile from writing broker.json back to a host.
      let localError: string | null = null
      try {
        tunnels?.stopAll()
        hostMetrics?.sync([])
        config = normalizeConfig({})
        for (const a of ALL_HOOK_AGENTS) removeHook(paths, a)
        removeSkill(paths)
        removeLauncher(paths)
        rmSync(paths.root, { recursive: true, force: true })
      } catch (err) {
        localError = err instanceof Error ? err.message : String(err)
      }
      const results = await Promise.all(remote.map(async (host) => ({ host, res: await uninstallOnSshHost(host.sshTarget) })))
      const done = results.filter((r) => r.res.ok).map((r) => r.host.name)
      const failed = results.filter((r) => !r.res.ok)
      const localNote = localError
        ? `Local uninstall failed: ${localError}.`
        : 'Removed hooks, skill, launcher, and ~/.agents/command-queue.'
      const doneNote = done.length > 0 ? ` Also uninstalled from ${done.join(', ')}.` : ''
      const failedNote =
        failed.length > 0
          ? ` Could not uninstall from ${failed.map((r) => `${r.host.name}: ${r.res.error ?? 'unknown error'}`).join('; ')}. Remove Command Queue from those hosts by hand.`
          : ''
      const ok = !localError && failed.length === 0
      lastNote = `${localNote}${doneNote}${failedNote}${localError ? '' : ' You can now remove the plugin in Orca.'}`
      return { ok, message: lastNote, state: buildPanelState(false) }
    }),
  )

  // Watch local file-backed queue directory so runs from other processes update immediately
  try {
    mkdirSync(paths.stateDir, { recursive: true })
    watchers.push(watch(paths.stateDir, { recursive: true }, () => scheduleBroadcast()))
  } catch {
    /* recursive watch may not be supported on some Linux kernels; polling still covers it */
  }

  // Periodic refresh: 3s while anything runs or waits, 15s when idle
  let lastPollAt = 0
  let lastIpSig = [...localIpv4Addresses()].sort().join(',')
  void refreshPaired()
  pollTimer = setInterval(() => {
    void syncHostMetrics()
    if (Date.now() - pairedAt > PAIRED_EVERY_MS) void refreshPaired()
    const snap = broker?.status({ sampleLocalCpu: false })
    const isBusy = snap?.queues.some((q) => q.holders.length + q.waiters.length > 0) ?? false
    const now = Date.now()
    if (!isBusy && now - lastPollAt < 15_000) return
    lastPollAt = now
    const ipSig = [...localIpv4Addresses()].sort().join(',')
    if (ipSig !== lastIpSig) {
      lastIpSig = ipSig
      void reconcileDirectSshHosts()
    }
    broadcast(isBusy)
  }, 3000)
  pollTimer.unref()

  broadcast(false)
}

export async function deactivate(): Promise<void> {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  for (const w of watchers.splice(0)) w.close()
  for (const d of disposables.splice(0)) d.dispose()
  tunnels?.stopAll()
  tunnels = null
  hostMetrics?.stopAll()
  hostMetrics = null
  if (broker) {
    await broker.stop()
    broker = null
  }
}
