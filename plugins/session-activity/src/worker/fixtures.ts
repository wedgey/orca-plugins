// Test-only: loads the recorded CLI answers in test/fixtures and replays them through a fake Cli.
import { readFileSync } from 'node:fs'
import type { Run, Step } from '../model/types'
import type { Cli } from './cli'

export const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`../../test/fixtures/${name}`, import.meta.url), 'utf8'))

/** The recorded terminal list without one terminal, such as a coordinator that is gone. */
export const terminalsWithout = (handle: string) => {
  const t = fixture('orca-terminal-list.json')
  t.result.terminals = t.result.terminals.filter((x: { handle: string }) => x.handle !== handle)
  return t
}

/** A Cli that answers by the first matching key (`gh api graphql`, `orca orchestration task-list`, ...) and records each call; `via[i]` is call i's environment, `cwds[i]` its folder. */
export function fakeCli(answers: Record<string, unknown | ((args: string[]) => unknown)>): Cli & { calls: string[][]; via: (string | null)[]; cwds: (string | null)[] } {
  const calls: string[][] = []
  const via: (string | null)[] = []
  const cwds: (string | null)[] = []
  const cli: Cli = async (tool, args, options) => {
    calls.push([tool, ...args])
    via.push(options?.environment ?? null)
    cwds.push(options?.cwd ?? null)
    const line = [tool, ...args].join(' ')
    const key = Object.keys(answers).find((k) => line.startsWith(k))
    if (key === undefined) throw new Error(`no fixture for: ${line.slice(0, 120)}`)
    const a = answers[key]
    return typeof a === 'function' ? (a as (args: string[]) => unknown)(args) : a
  }
  return Object.assign(cli, { calls, via, cwds })
}

/** Sub-issue `n` of the hand-written epic, answered as an issue read on its own. */
export const issueAnswer = (n: number, patch: Record<string, unknown> = {}) => {
  const sub = fixture('gh-epic-handwritten.json').data.repository.issue.subIssues.nodes.find((i: { number: number }) => i.number === n)
  return { data: { repository: { issue: { ...sub, ...patch } } } }
}

/** A run as the model holds it: issue #1171 or the README task, with steps in the given states. */
export const runWith = (kind: 'issue' | 'task', state: Run['state'], steps: Step['state'][] = [], over: Partial<Run> = {}): Run => ({
  id: kind === 'issue' ? 'wedgey/storefront#1171' : 'task:run_readme',
  kind,
  number: kind === 'issue' ? 1171 : null,
  title: kind === 'issue' ? 'Coupon total rounds down at checkout' : 'README task',
  url: kind === 'issue' ? 'https://github.com/wedgey/storefront/issues/1171' : null,
  state,
  steps: steps.map((s, i) => ({ id: `t_${i}`, title: `Step ${i + 1}`, state: s, startedAt: null, waitsFor: [], error: s === 'Failed' ? 'Spec times out after 120 s.' : null })),
  prs: [],
  question: null,
  lanes: [],
  profile: null,
  workspace: null,
  startedAt: '2026-12-07T01:00:00.000Z',
  startedBy: 'start',
  lastActivityAt: null,
  lastReadAt: null,
  readError: null,
  hasSession: true,
  error: null,
  ...over
})

/** The recorded run's terminals are in this worktree, so a test focused on it sees the recorded epic. */
export const SPIKE_PATH = '/var/tmp/spike18/repo'
export const SPIKE = `6e653439-2257-4ece-80f9-93371d69f690::${SPIKE_PATH}`

/** Host answers that focus one workspace, on this computer unless `hostId` names another. */
export const focusOn = (workspaceId: string, path: string, hostId: string | null = 'local') => ({
  'workspace.readContext': { workspaceId, branch: 'main', displayName: 'repo', terminals: [] },
  'workspace.list': { workspaces: [{ id: workspaceId, kind: 'worktree', name: 'repo', path, branch: 'main', hostId }], truncated: false }
})
