import type { AgentNow, PullRequest, Workspace } from '../model/types'
import type { Cli } from './cli'
import { isFocus, sameIdentity, type Focus, type Tree } from './focus'
import type { TrackerTicket } from './github'
import { isJiraKey, keyIn } from './jira'
import { orca } from './orca'

export type SpaceAgent = AgentNow & { terminal: string | null; paneKey: string | null }
/** One workspace of `orca worktree ps`: what it links, its branch's PR and the agents open in it. */
export type Space = Tree & {
  env: string | null
  id: string
  repoId: string | null
  name: string
  branch: string | null
  issue: Workspace['issue']
  /** What an explicit link names: a GitHub issue number, or an issue key. */
  linked: (number | string)[]
  pr: (PullRequest & { title: string | null }) | null
  agents: SpaceAgent[]
  lastOutputAt: number | null
}

const STATE: Record<string, AgentNow['state']> = { working: 'Working', waiting: 'Needs you', blocked: 'Needs you', done: 'Idle' }
const PR_STATE: Record<string, PullRequest['state']> = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' }
const RANK: Record<AgentNow['state'], number> = { 'Needs you': 0, Working: 1, Idle: 2 }
/** Orca's dispatch preamble and its message notices are Orca's words, not the work. */
const ORCA_PROMPT = /^You (are working inside Orca|have \d+ orchestration)/

const iso = (ms: unknown): string | null => (typeof ms === 'number' && ms > 0 ? new Date(ms).toISOString() : null)
/** Titles wrap in the panel, so the cap only stops a runaway one. */
const TITLE_MAX = 300
const oneLine = (s: unknown, max = TITLE_MAX): string | null => {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''
  return !t ? null : t.length > max ? `${t.slice(0, max).trimEnd()}…` : t
}

function agentOf(a: any): SpaceAgent | null {
  const state = STATE[a?.state]
  if (!state || a.hasLivePty === false) return null
  const said = a.programStatus?.state === 'working' ? oneLine(a.programStatus.message, 100) : null
  return {
    state,
    agent: a.agentType ?? 'agent',
    title: oneLine(a.taskTitle) ?? oneLine(a.conversationName) ?? (ORCA_PROMPT.test(a.prompt ?? '') ? null : oneLine(a.prompt, 100)),
    step: state === 'Working' ? (said ?? oneLine(a.toolName)) : null,
    message: state === 'Needs you' ? oneLine(a.lastAssistantMessage) : null,
    since: iso(a.stateStartedAt),
    terminal: a.address ?? null,
    paneKey: a.paneKey ?? null
  }
}

function prOf(p: any): Space['pr'] {
  const state = PR_STATE[p?.state]
  // Orca answers `unknown`, without a link, for a PR it has not read yet.
  if (!state || !p.url) return null
  const c = p.checksSummary ?? {}
  return {
    number: p.number,
    url: p.url,
    title: oneLine(p.title),
    state,
    review: null,
    checks: { done: c.passed ?? 0, total: c.total ?? 0, failing: c.failed ?? 0, running: (c.pending ?? 0) > 0 }
  }
}

const keyOf = (item: any): string | null => item?.identifier ?? item?.jiraIdentifier ?? null

/** The ticket a workspace links, from any task manager: one the plugin has no reader for still shows by its label. */
function issueOf(w: any): Space['issue'] {
  const item = [...(w.linkedItems ?? []), w.linkedWorkItem].find((i: any) => i?.type === 'issue')
  if (item && (keyOf(item) || item.number)) return { label: keyOf(item) ?? `#${item.number}`, title: oneLine(item.title), url: item.url ?? null }
  const number = w.linkedIssue || w.linkedGitLabIssue
  const label = number ? `#${number}` : w.linkedLinearIssue
  return label ? { label: String(label), title: null, url: null } : null
}

export async function readSpaces(cli: Cli, env: string | null): Promise<Space[]> {
  // The default page may leave workspaces out.
  const { worktrees } = await orca(cli, ['worktree', 'ps', '--limit', '1000'])
  return (worktrees as any[])
    .filter((w) => !w.isArchived)
    .map((w) => ({
      env,
      id: w.worktreeId,
      repoId: w.repoId ?? null,
      name: w.displayName || w.path,
      path: w.path,
      branch: w.branch?.replace(/^refs\/heads\//, '') || null,
      parent: w.parentWorktreeId ?? null,
      run: null,
      identity: w.identity?.key ?? null,
      instanceId: w.worktreeInstanceId ?? w.identity?.instanceId ?? null,
      address: w.address?.worktree ?? null,
      issue: issueOf(w),
      linked: [w.linkedIssue, ...((w.linkedItems ?? []) as any[]).filter((i) => i?.type === 'issue').map((i) => keyOf(i) ?? i.number)].filter(Boolean),
      pr: prOf(w.linkedPR),
      agents: ((w.agents ?? []) as any[]).map(agentOf).filter((a): a is SpaceAgent => a !== null),
      lastOutputAt: w.lastOutputAt ?? w.lastActivityAt ?? null
    }))
}

/** The agent a row speaks for: one that needs you, else one that works, else the one that stopped last. */
export const topAgent = (agents: readonly SpaceAgent[]): SpaceAgent | null =>
  [...agents].sort((a, b) => RANK[a.state] - RANK[b.state] || (b.since ?? '').localeCompare(a.since ?? ''))[0] ?? null

type Named = Pick<TrackerTicket, 'id' | 'number'>
/** As `laneOf` reads a title: `#12`, or `12:` at the start. */
const inTitle = (t: Named, text: string): boolean => (isJiraKey(t.id) ? keyIn(t.id, text) : new RegExp(`#${t.number}(?!\\d)|^\\s*${t.number}:`).test(text))
/** `fix/12-login`, `issue-12`; a number further in counts from 3 digits, as `node-20` is a version. */
const inBranch = (t: Named, text: string): boolean => {
  if (isJiraKey(t.id)) return keyIn(t.id, text)
  const at = t.number > 99 ? '(?<![\\w.])' : '(?:^|/)(?:issue-?|gh-?|ticket-?)?'
  return new RegExp(`${at}${t.number}(?![\\w.])`).test(text)
}

/** The one ticket a text names; the one it starts with when it names several, else none. */
function named<T extends Named>(tickets: readonly T[], text: string | null | undefined, names = inTitle): T | null {
  if (!text) return null
  const all = tickets.filter((t) => names(t, text))
  return all.length < 2 ? (all[0] ?? null) : (all.find((t) => names(t, text.trim().split(/\s+/)[0])) ?? null)
}

/**
 * The epic ticket a workspace works: the link set in Orca, then the Orca task that made the workspace, then its PR or branch.
 * Later tasks in the same workspace (review fixes, a rebase) stay on the ticket whatever their titles say.
 */
export function ticketFor<T extends Named & Pick<TrackerTicket, 'prs'>>(space: Pick<Space, 'linked' | 'branch' | 'pr'>, tickets: readonly T[], taskTitle?: string | null): T | null {
  return (
    tickets.find((t) => space.linked.some((l) => (isJiraKey(t.id) ? String(l).toUpperCase() === t.id : l === t.number))) ??
    named(tickets, taskTitle) ??
    tickets.find((t) => t.prs.some((p) => p.number === space.pr?.number || (!!space.branch && p.branch === space.branch))) ??
    named(tickets, space.branch, inBranch) ??
    named(tickets, space.pr?.title)
  )
}

/** The focused workspace first, then the workspaces made from it, at any depth. */
export function familyOf(focus: Focus | null, spaces: ReadonlyMap<string | null, Space[]>): Space[] {
  if (!focus) return []
  // By id before by folder: two hosts of one runtime can hold a checkout at the same path.
  const same = [(r: Space) => r.id === focus.workspaceId || r.id === focus.rowId, (r: Space) => sameIdentity(focus.workspaceId, r), (r: Space) => isFocus(focus, r.env, r.id, r.path)]
  const all = [...spaces.values()].flat()
  const root = same.map((is) => all.find(is)).find(Boolean)
  if (!root) return []
  const rows = spaces.get(root.env) ?? []
  const out = [root]
  for (let i = 0; i < out.length; i++) out.push(...rows.filter((r) => r.parent === out[i].id && !out.includes(r)))
  return out
}

/** What the panel gets of an agent: no terminal handle or pane key. */
export const agentNow = ({ terminal: _, paneKey: __, ...a }: SpaceAgent): AgentNow => a

/** A workspace's id in the model; worktree ids repeat across environments. */
export const spaceKey = (s: Pick<Space, 'env' | 'id'>): string => `${s.env ?? ''}|${s.id}`

/** The PR as the model holds it, without the title that only names a card. */
export const prNow = (pr: Space['pr']): PullRequest | null => {
  if (!pr) return null
  const { title: _, ...rest } = pr
  return rest
}

export function workspaceOf(s: Space, focused: boolean, shownIn: string | null): Workspace {
  const top = topAgent(s.agents)
  return {
    id: spaceKey(s),
    title: s.issue?.title ?? top?.title ?? s.pr?.title ?? s.name,
    name: s.name,
    branch: s.branch,
    focused,
    shownIn,
    issue: s.issue,
    pr: prNow(s.pr),
    agent: top && agentNow(top),
    agents: s.agents.length,
    lastActivityAt: iso(s.lastOutputAt)
  }
}
