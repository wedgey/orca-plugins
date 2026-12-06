import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type CliCode = 'not_found' | 'rate_limited' | 'failed'

export class CliError extends Error {
  constructor(readonly code: CliCode, message: string) {
    super(message)
  }
}

export type Tool = 'gh' | 'orca'

/** Runs a CLI and resolves with its parsed JSON; rejects with a CliError. Injected so tests replay fixtures. `environment` runs gh on that saved Orca environment's computer. */
export type Cli = (tool: Tool, args: string[], options?: { cwd?: string; environment?: string }) => Promise<unknown>

/** A GUI app's PATH often lacks these, so an ENOENT tries the install paths next (spike #18). */
export const candidates = (tool: Tool): string[] =>
  tool === 'orca' ? ['orca', join(homedir(), '.orca/cli/bin/orca')] : ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh']

type Ran = { ok: true; stdout: string } | { ok: false; enoent: boolean; message: string }

const run = (file: string, args: string[], cwd?: string): Promise<Ran> =>
  new Promise((resolve) =>
    execFile(file, args, { cwd, maxBuffer: 16 << 20, timeout: 30_000 }, (err, stdout, stderr) => {
      if (!err) return resolve({ ok: true, stdout })
      const enoent = (err as NodeJS.ErrnoException).code === 'ENOENT'
      resolve({ ok: false, enoent, message: err.killed ? `${file} timed out` : String(stderr || stdout || err.message).trim() })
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
      throw new CliError(RATE_LIMIT.test(ran.message) ? 'rate_limited' : 'failed', message)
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

// shortcut: one new connection per read; ControlPersist could reuse one, but an older ssh keeps the caller's stderr open until it ends. Add it once tested on a Mac.
const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'LogLevel=ERROR']

/** The CLI the worker uses. `run` and `sshConfig` are injected so tests cover the SSH path without ssh. */
export function createCli({ run = runJson, sshConfig = readSshConfig }: { run?: typeof runJson; sshConfig?: () => string } = {}): Cli {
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

  /** gh runs on the environment's computer, with its install and its GitHub login. */
  async function overSsh(environment: string, argv: string[], cwd?: string): Promise<unknown> {
    let alias = environment
    try {
      alias = await aliasOf(environment)
      return await run(['ssh'], [...SSH_OPTIONS, '--', alias, remoteCommand(argv, cwd)])
    } catch (e) {
      if (!(e instanceof CliError)) throw e
      // not_found would tell the panel to install gh on this computer.
      throw new CliError(e.code === 'rate_limited' ? 'rate_limited' : 'failed', e.code === 'not_found' ? `${e.message} (needed to reach ${alias})` : `${alias}: ${e.message}`)
    }
  }

  return (tool, args, options) =>
    tool === 'gh' && options?.environment ? overSsh(options.environment, [tool, ...args], options.cwd) : run(candidates(tool), args, options?.cwd)
}

export const nodeCli = createCli()
