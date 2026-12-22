import { execFile, spawn as nodeSpawn } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type CliCode = 'not_found' | 'rate_limited' | 'failed'

export class CliError extends Error {
  /** `exit`: the process's exit code (ssh's own failures are 255); `command`: the remote command an ssh read ran. */
  constructor(readonly code: CliCode, message: string, readonly detail: { exit?: number; command?: string } = {}) {
    super(message)
  }
}

export type Tool = 'gh' | 'orca'

/** Runs a CLI and resolves with its parsed JSON; rejects with a CliError. Injected so tests replay fixtures. `environment` runs the tool on that saved Orca environment's computer, over SSH. */
export type Cli = (tool: Tool, args: string[], options?: { cwd?: string; environment?: string }) => Promise<unknown>

/** A GUI app's PATH often lacks these, so an ENOENT tries the install paths next (spike #18). */
export const candidates = (tool: Tool): string[] =>
  tool === 'orca' ? ['orca', join(homedir(), '.orca/cli/bin/orca')] : ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh']

type Ran = { ok: true; stdout: string } | { ok: false; enoent: boolean; message: string; exit?: number }

const run = (file: string, args: string[], cwd?: string): Promise<Ran> =>
  new Promise((resolve) =>
    execFile(file, args, { cwd, maxBuffer: 16 << 20, timeout: 30_000 }, (err, stdout, stderr) => {
      if (!err) return resolve({ ok: true, stdout })
      const code = (err as { code?: unknown }).code
      resolve({ ok: false, enoent: code === 'ENOENT', message: err.killed ? `${file} timed out` : String(stderr || stdout || err.message).trim(), ...(typeof code === 'number' && { exit: code }) })
    })
  )

const RATE_LIMIT = /rate limit/i

export async function runJson(files: string[], args: string[], cwd?: string): Promise<unknown> {
  // execFile reports a missing cwd as ENOENT, which would read as a missing CLI.
  if (cwd && !existsSync(cwd)) throw new CliError('failed', `Folder not found on this computer: ${cwd}`)
  for (const file of files) {
    const ran = await run(file, args, cwd)
    if (!ran.ok && ran.enoent) continue
    if (!ran.ok) {
      // `orca --json` prints its error as JSON on stdout and exits non-zero.
      const orcaError = tryJson(ran.message) as { error?: { message?: string } } | undefined
      const message = orcaError?.error?.message ?? ran.message.split('\n')[0]
      throw new CliError(RATE_LIMIT.test(ran.message) ? 'rate_limited' : 'failed', message, { exit: ran.exit })
    }
    const json = tryJson(ran.stdout)
    if (json === undefined) throw new CliError('failed', `${file} ${args[0]}: output is not JSON`)
    return json
  }
  throw new CliError('not_found', `CLI not found: tried ${files.join(', ')}`)
}

const tryJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const quote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`

/** One line for the remote shell: ssh joins its arguments with spaces, so each word is quoted. */
export const remoteCommand = (argv: string[], cwd?: string): string => (cwd ? `cd ${quote(cwd)} && ` : '') + argv.map(quote).join(' ')

/** The `~/.ssh/config` alias for an Orca environment name, as command-queue finds it: the alias or HostName that matches, else the name itself. */
export function sshAlias(name: string, config: string): string | null {
  const lower = name.toLowerCase()
  let current: string[] = []
  const hosts: { alias: string; hostName?: string }[] = []
  for (const raw of config.split(/\r?\n/)) {
    const [key, ...rest] = raw.replace(/#.*$/, '').trim().split(/\s+/)
    if (/^match$/i.test(key)) current = []
    else if (/^host$/i.test(key)) {
      current = rest.filter((a) => a && !/[*?![\]]/.test(a))
      hosts.push(...current.map((alias) => ({ alias })))
    } else if (/^hostname$/i.test(key) && rest[0]) for (const h of hosts.filter((h) => current.includes(h.alias))) h.hostName ??= rest[0]
  }
  const hit = hosts.find((h) => h.alias.toLowerCase() === lower) ?? hosts.find((h) => h.hostName?.toLowerCase() === lower)
  const alias = hit?.alias ?? name
  // ssh would read an alias that starts with "-" as an option, such as -oProxyCommand=…, and run it here.
  return /^[\w.@:%+=,~-]+$/.test(alias) && !alias.startsWith('-') ? alias : null
}

const readSshConfig = (): string => {
  try {
    return readFileSync(join(homedir(), '.ssh', 'config'), 'utf8')
  } catch {
    return ''
  }
}

const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'LogLevel=ERROR']
/** One connection per host that every read rides; it never forks away, so the worker owns its pid and stops it. */
const MASTER_OPTIONS = ['-M', '-N', '-T', '-o', 'ControlPersist=no', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', ...SSH_OPTIONS]
/** After a master exits, the next read starts another no sooner than this, doubled per exit up to the cap. */
export const MASTER_RETRY_MS = 5_000
export const MAX_MASTER_RETRY_MS = 300_000
/** A master that held this long was healthy, so its exit starts the wait over. */
export const MASTER_HELD_MS = 60_000
/** ssh exits 255 for its own failures (connect, proxy, a refused session on the master), never for the remote command's. */
const SSH_FAILED = 255

type Child = { on(event: 'exit' | 'error', listener: () => void): unknown; kill(): unknown }
type Spawn = (file: string, args: string[], options: { stdio: 'ignore' }) => Child
// A socket path is capped near 104 bytes and macOS's tmpdir is long, so the folder sits in /tmp.
export const CONTROL_ROOT = '/tmp'
export const CONTROL_PREFIX = 'sa-ssh-'
const controlDir = () => mkdtempSync(join(CONTROL_ROOT, CONTROL_PREFIX))
/** A master folder with no pid file (a crash between making it and writing the pid) is removed once this old. */
const ORPHAN_MS = 86_400_000

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM: alive, someone else's process.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}
const exitMaster = (socket: string) =>
  new Promise<void>((resolve) => execFile('ssh', ['-O', 'exit', '-o', `ControlPath=${socket}`, 'orphan'], { timeout: 5_000 }, () => resolve()))

/**
 * Masters a worker left when it was killed hard: each of this user's folders whose worker is gone has every master told to exit and is removed.
 * A folder whose worker is alive is never touched. Errors are ignored: this only tidies.
 */
export async function reapMasters({ root = CONTROL_ROOT, alive = pidAlive, exit = exitMaster, now = Date.now }: { root?: string; alive?: (pid: number) => boolean; exit?: (socket: string) => Promise<void>; now?: () => number } = {}): Promise<void> {
  let names: string[] = []
  try {
    names = readdirSync(root).filter((n) => n.startsWith(CONTROL_PREFIX))
  } catch {
    return
  }
  const uid = process.getuid?.()
  await Promise.all(
    names.map(async (name) => {
      const dir = join(root, name)
      try {
        // lstat, never stat: /tmp is shared, and a link named like ours could point at the owner's own ControlMaster folder.
        // Only a real 0700 folder of this user, as mkdtemp makes it, is ours.
        const stat = lstatSync(dir)
        if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid) || (stat.mode & 0o777) !== 0o700) return
        const pidFile = join(dir, 'pid')
        const pid = lstatSync(pidFile, { throwIfNoEntry: false })?.isFile() ? Number(readFileSync(pidFile, 'utf8')) || null : null
        if (pid ? alive(pid) : now() - stat.mtimeMs < ORPHAN_MS) return
        const sockets = readdirSync(dir).map((f) => join(dir, f)).filter((f) => lstatSync(f).isSocket())
        await Promise.all(sockets.map((f) => exit(f).catch(() => {})))
        rmSync(dir, { recursive: true, force: true })
      } catch {}
    })
  )
}

/** Orca puts its CLI in a folder that only its own terminals have on their PATH. */
const HOST_ORCA = ['sh', '-c', 'PATH="$PATH:$HOME/.orca/cli/bin" exec orca "$@"', 'orca']

/** The CLI the worker uses. `run`, `spawn` and `sshConfig` are injected so tests cover the SSH path without ssh. `stop` ends every master. */
export function createCli({
  run = runJson,
  sshConfig = readSshConfig,
  spawn = nodeSpawn as unknown as Spawn,
  now = Date.now,
  makeDir = controlDir
}: { run?: typeof runJson; sshConfig?: () => string; spawn?: Spawn; now?: () => number; makeDir?: () => string } = {}): Cli & { stop(): void } {
  const aliases = new Map<string, Promise<string>>()
  const aliasOf = (environment: string): Promise<string> => {
    if (!aliases.has(environment)) {
      const found = (async () => {
        const listed = (await run(candidates('orca'), ['environment', 'list', '--json'])) as { result?: { environments?: { id: string; name: string }[] } }
        const name = listed?.result?.environments?.find((e) => e.id === environment)?.name
        if (!name) throw new CliError('failed', `Orca has no saved environment ${environment}`)
        const alias = sshAlias(name, sshConfig())
        if (!alias) throw new CliError('failed', `No SSH host for the Orca environment "${name}"`)
        return alias
      })()
      aliases.set(environment, found)
      found.catch(() => aliases.delete(environment))
    }
    return aliases.get(environment)!
  }

  let dir: string | null | undefined
  let stopped = false
  const masters = new Map<string, { path: string; child: Child | null; exits: number; next: number }>()
  /** The host's master socket, starting the master when it is not running and its retry wait is over; null without a folder for it. */
  const socketOf = (alias: string): string | null => {
    if (stopped) return null
    if (dir === undefined) {
      try {
        dir = makeDir()
        // The worker's pid, so a later worker can tell this folder's masters were orphaned by a crash.
        writeFileSync(join(dir, 'pid'), String(process.pid))
        process.once('exit', stop)
      } catch {
        dir = null
      }
    }
    if (!dir) return null
    let m = masters.get(alias)
    if (!m) masters.set(alias, (m = { path: join(dir, String(masters.size)), child: null, exits: 0, next: 0 }))
    if (!m.child && now() >= m.next) {
      const master = m
      // A socket a killed master left would stop the new one from binding its path.
      rmSync(master.path, { force: true })
      const child = spawn('ssh', ['-o', `ControlPath=${master.path}`, ...MASTER_OPTIONS, '--', alias], { stdio: 'ignore' })
      const started = now()
      master.child = child
      const gone = () => {
        if (master.child !== child) return
        master.child = null
        master.exits = now() - started >= MASTER_HELD_MS ? 1 : master.exits + 1
        master.next = now() + Math.min(MASTER_RETRY_MS * 2 ** (master.exits - 1), MAX_MASTER_RETRY_MS)
      }
      child.on('exit', gone)
      child.on('error', gone)
    }
    return m.path
  }
  function stop() {
    stopped = true
    process.off('exit', stop)
    for (const m of masters.values()) m.child?.kill()
    masters.clear()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }

  /** gh runs on the environment's computer, with its install and its GitHub login, riding the host's master; ssh connects on its own while no master is up. */
  async function overSsh(environment: string, argv: string[], cwd?: string): Promise<unknown> {
    let alias = environment
    const command = argv.slice(0, 3).join(' ')
    try {
      alias = await aliasOf(environment)
      // ControlMaster=no on every read: a user's `ControlMaster auto` with ControlPersist would fork a master that holds the read's stderr open.
      const oneShot = [...SSH_OPTIONS, '-o', 'ControlMaster=no', '--', alias, remoteCommand(argv, cwd)]
      const path = socketOf(alias)
      try {
        return await run(['ssh'], path ? ['-o', `ControlPath=${path}`, ...oneShot] : oneShot)
      } catch (e) {
        // ssh's own failure, such as a ProxyCommand that died or a session the master refused: one more try on a connection of its own.
        if (!(e instanceof CliError) || e.detail.exit !== SSH_FAILED) throw e
        return await run(['ssh'], oneShot)
      }
    } catch (e) {
      if (!(e instanceof CliError)) throw e
      // not_found would tell the panel to install gh on this computer.
      throw new CliError(e.code === 'rate_limited' ? 'rate_limited' : 'failed', e.code === 'not_found' ? `${e.message} (needed to reach ${alias})` : `${alias}: ${e.message}`, { exit: e.detail.exit, command })
    }
  }

  const cli: Cli = (tool, args, options) =>
    options?.environment ? overSsh(options.environment, [...(tool === 'orca' ? HOST_ORCA : [tool]), ...args], options.cwd) : run(candidates(tool), args, options?.cwd)
  return Object.assign(cli, { stop })
}
