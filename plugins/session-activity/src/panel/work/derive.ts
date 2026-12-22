// Pure reads of a workspace and its agent: every line the panel draws of them is a unit test here.
import type { Tone } from 'orca'
import type { AgentNow, Ticket, Workspace } from '../../model/types'
import { ago } from '../shell-derive'

const AGENT_TONE: Record<AgentNow['state'], Tone> = { 'Needs you': 'warning', Working: 'accent', Idle: 'neutral' }

/** "Working 4 min: Fix the login test", "Needs you for 2 min", "Idle 12 min". A title the row shows already (`shown`) is left out. */
export function agentLine(a: AgentNow, now: number, shown?: string): string {
  const time = a.since ? ago(a.since, now) : null
  if (a.state === 'Needs you') return time ? `Needs you for ${time}` : 'Needs you'
  const head = [a.state, time].filter(Boolean).join(' ')
  return a.state === 'Working' && a.title && a.title !== shown ? `${head}: ${a.title}` : head
}

/** The Badge of a workspace card: what its agent does, else how its PR stands. */
export function workBadge(w: Workspace): { text: string; tone: Tone } | null {
  if (w.agent) return { text: w.agent.state, tone: AGENT_TONE[w.agent.state] }
  if (!w.pr) return null
  return { text: w.pr.state === 'Open' ? 'PR open' : w.pr.state, tone: w.pr.state === 'Merged' ? 'success' : 'neutral' }
}

/** "Working 4 min · Reading the tests"; the session's name when the card's title is something else. */
export function workLine(w: Workspace, now: number): string | null {
  if (!w.agent) return w.lastActivityAt ? `last activity ${ago(w.lastActivityAt, now)} ago` : null
  const others = w.agents > 1 ? `${w.agents} sessions open` : null
  return [agentLine(w.agent, now, w.title), w.agent.step, others].filter(Boolean).join(' · ')
}

/** "dandori-comparison · wedgey/dandori-comparison"; the branch alone when the name repeats it. */
export const placeLine = (w: Workspace): string => (!w.branch || w.branch === w.name ? w.name : `${w.name} · ${w.branch}`)

/** No agent is open there, or its PR is settled and the agent only idles: nothing left to follow. */
export const isQuiet = (w: Workspace): boolean => !w.agent || (w.agent.state === 'Idle' && (w.pr?.state === 'Merged' || w.pr?.state === 'Closed'))

const RANK: Record<AgentNow['state'], number> = { 'Needs you': 0, Working: 1, Idle: 2 }
const rank = (a: AgentNow | null) => (a ? RANK[a.state] : 3)

/** The workspaces no ticket, run or epic shows: the focused one, the others by attention, and the quiet ones. */
export function cardsOf(workspaces: readonly Workspace[]): { focused: Workspace | null; others: Workspace[]; quiet: Workspace[] } {
  const own = workspaces.filter((w) => !w.shownIn)
  const rest = own.filter((w) => !w.focused).sort((a, b) => rank(a.agent) - rank(b.agent))
  return { focused: own.find((w) => w.focused) ?? null, others: rest.filter((w) => !isQuiet(w)), quiet: rest.filter(isQuiet) }
}

const CLOSED = ['Merged', 'Canceled']
const WAITING = ['Queued', 'Blocked', 'Unknown']
const busy = (t: Ticket) => !!t.agent && t.agent.state !== 'Idle'

/** An epic's tickets as the panel lists them: what moves now (attention first), what waits, what is finished. */
export function groupTickets(tickets: readonly Ticket[]): { active: Ticket[]; waiting: Ticket[]; closed: Ticket[] } {
  const sorted = [...tickets].sort((a, b) => a.number - b.number)
  const closed = sorted.filter((t) => CLOSED.includes(t.state) && !busy(t))
  const waiting = sorted.filter((t) => WAITING.includes(t.state) && !busy(t))
  const first = (t: Ticket) => (t.state === 'Needs you' ? 0 : t.state === 'Failed' || t.state === 'Stuck' ? 1 : busy(t) ? 2 : 3)
  const active = sorted.filter((t) => !closed.includes(t) && !waiting.includes(t)).sort((a, b) => first(a) - first(b))
  return { active, waiting, closed }
}

/** Without its run an epic has no ticket that is known to wait. */
export const waitingLine = (waiting: readonly Ticket[]): string => `${waiting.some((t) => t.state === 'Unknown') ? 'Not read' : 'To do'} · ${waiting.length}`

/** "15 merged", or "15 merged · 1 canceled". */
export function closedLine(closed: readonly Ticket[]): string {
  const n = (s: string) => closed.filter((t) => t.state === s).length
  return [n('Merged') && `${n('Merged')} merged`, n('Canceled') && `${n('Canceled')} canceled`].filter(Boolean).join(' · ')
}

/** How many agents work in what the panel shows; each workspace counts once. */
export const workingCount = (workspaces: readonly Workspace[]): number => workspaces.filter((w) => w.agent?.state === 'Working').length
