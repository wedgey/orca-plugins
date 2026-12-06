// Test-only: loads the recorded CLI answers in test/fixtures and replays them through a fake Cli.
import { readFileSync } from 'node:fs'
import type { Cli } from './cli'

export const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`../../test/fixtures/${name}`, import.meta.url), 'utf8'))

/** A Cli that answers by the first matching key (`gh api graphql`, `orca orchestration task-list`, ...) and records each call; `via[i]` is call i's environment. */
export function fakeCli(answers: Record<string, unknown | ((args: string[]) => unknown)>): Cli & { calls: string[][]; via: (string | null)[] } {
  const calls: string[][] = []
  const via: (string | null)[] = []
  const cli: Cli = async (tool, args, options) => {
    calls.push([tool, ...args])
    via.push(options?.environment ?? null)
    const line = [tool, ...args].join(' ')
    const key = Object.keys(answers).find((k) => line.startsWith(k))
    if (key === undefined) throw new Error(`no fixture for: ${line.slice(0, 120)}`)
    const a = answers[key]
    return typeof a === 'function' ? (a as (args: string[]) => unknown)(args) : a
  }
  return Object.assign(cli, { calls, via })
}
