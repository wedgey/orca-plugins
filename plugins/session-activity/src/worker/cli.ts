import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type CliCode = 'not_found' | 'rate_limited' | 'failed'

export class CliError extends Error {
  constructor(readonly code: CliCode, message: string) {
    super(message)
  }
}

export type Tool = 'gh' | 'orca'

/** Runs a CLI and resolves with its parsed JSON; rejects with a CliError. Injected so tests replay fixtures. */
export type Cli = (tool: Tool, args: string[], options?: { cwd?: string }) => Promise<unknown>

/** A GUI app's PATH often lacks these, so an ENOENT tries the install paths next (spike #18). */
export const candidates = (tool: Tool): string[] =>
  tool === 'orca' ? ['orca', join(homedir(), '.orca/cli/bin/orca')] : ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh']

type Ran = { ok: true; stdout: string } | { ok: false; enoent: boolean; message: string }

const run = (file: string, args: string[], cwd?: string): Promise<Ran> =>
  new Promise((resolve) =>
    execFile(file, args, { cwd, maxBuffer: 16 << 20, timeout: 30_000 }, (err, stdout, stderr) => {
      if (!err) return resolve({ ok: true, stdout })
      const enoent = (err as NodeJS.ErrnoException).code === 'ENOENT'
      resolve({ ok: false, enoent, message: String(stderr || stdout || err.message).trim() })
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

export const nodeCli: Cli = (tool, args, options) => runJson(candidates(tool), args, options?.cwd)
