// Pure reads of the model for the shell: no components, so each is a unit test.
import type { Tone } from 'orca'
import { labelOf } from '../model/label'
import type { ActivityEvent, Epic, Lanes, LaneState, Profile, ReadError, RunActivityEvent, Ticket } from '../model/types'

/** `owner/repo#1103` -> `1103`. */
export const numberOf = (id: string): string => id.slice(id.lastIndexOf('#') + 1)
/** The worker titles a placeholder epic with its id until the first read lands. */
export const epicTitle = (e: Epic): string => (e.title && e.title !== e.id ? `${labelOf(e.id)} ${e.title}` : labelOf(e.id))
/** Where an epic lives, and who a read error could not reach. */
export const trackerName = (e: Pick<Epic, 'source'>): string => (e.source.kind === 'jira' ? 'Jira' : 'GitHub')
export const sourceName = (s: ReadError['source'] | undefined): string => ({ orca: 'Orca', jira: 'Jira', github: 'GitHub' })[s ?? 'github']

const FOLDED: Partial<Record<Epic['end'], string>> = { done: 'done', failed: 'ended', stopped: 'stopped' }
/** A finished epic's folded title ends in its state, so it reads without opening. */
export const foldedTitle = (e: Epic): string => (FOLDED[e.end] ? `${epicTitle(e)} · ${FOLDED[e.end]}` : epicTitle(e))
/** The host cuts a Collapsible's title at one line with no tooltip: an open group shows its key there and the whole title in its body. */
export const openTitle = (e: Epic): string => [labelOf(e.id), FOLDED[e.end]].filter(Boolean).join(' · ')
/** Finished epics fold under the running ones; each side keeps its start order. */
export const finishedLast = (epics: Epic[]): Epic[] => [...epics.filter((e) => e.end === 'running'), ...epics.filter((e) => e.end !== 'running')]

export function ago(from: string, now: number): string {
  const mins = Math.max(1, Math.floor((now - Date.parse(from)) / 60_000))
  if (mins < 60) return `${mins} min`
  if (mins < 1440) return `${Math.floor(mins / 60)} h${mins % 60 ? ` ${String(mins % 60).padStart(2, '0')} min` : ''}`
  return `${Math.floor(mins / 1440)} d`
}

/** Atoms have no line clamp, so the 2-line clamp is a length cut: about two lines at 350 wide. */
export const QUESTION_MAX = 120
export const clamp = (text: string, max = QUESTION_MAX): string => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text)

export const askedLine = (t: Ticket, now: number): string | null => (t.question ? `asked ${ago(t.question.askedAt, now)} ago` : null)

export const totals = (epics: readonly Epic[]) => ({
  needsYou: epics.reduce((n, e) => n + e.counts.needsYou, 0),
  failed: epics.reduce((n, e) => n + e.counts.failed, 0)
})

export type Located = { epic: Epic; ticket: Ticket }

/** Asks newest first; failures in epic start order. */
export function callouts(epics: readonly Epic[]): { asks: Located[]; failed: Located[] } {
  const all = epics.flatMap((epic) => epic.tickets.map((ticket) => ({ epic, ticket })))
  const asked = (l: Located) => Date.parse(l.ticket.question?.askedAt ?? '') || 0
  return {
    asks: all.filter((l) => l.ticket.state === 'Needs you').sort((a, b) => asked(b) - asked(a)),
    failed: all.filter((l) => l.ticket.state === 'Failed')
  }
}

export const lanesOf = (e: Epic) => ({
  cards: e.tickets.filter((t) => t.holdsLane),
  queued: e.tickets.filter((t) => t.state === 'Queued')
})

const AGENTS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex' }
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function profileLine(p: Profile | null): string | undefined {
  if (!p) return undefined
  return [AGENTS[p.agent] ?? cap(p.agent), p.model && cap(p.model), p.effort].filter(Boolean).join(' · ')
}

export const stateTone = (s: LaneState): Tone =>
  ({ 'Needs you': 'warning', Failed: 'danger', Stuck: 'warning', Merged: 'success', Canceled: 'neutral', 'Merge-ready': 'success', Running: 'accent', 'In review': 'accent', 'PR open': 'accent', Queued: 'neutral', Blocked: 'neutral', Unknown: 'neutral' })[s] as Tone

/** A lane is stuck after this long without activity, so its line turns warning. */
const STUCK_MS = 30 * 60_000

/** Lane row line 2: the ask while it waits, else its last activity. */
export function laneLine(t: Pick<Ticket, 'state' | 'lastActivityAt'>, now: number): { text: string; tone: Tone | undefined } | null {
  if (t.state === 'Needs you') return { text: 'keeps its lane while it waits', tone: undefined }
  if (!t.lastActivityAt) return null
  return { text: `last activity ${ago(t.lastActivityAt, now)} ago`, tone: now - Date.parse(t.lastActivityAt) >= STUCK_MS ? 'warning' : undefined }
}

export const lanesInUse = ({ inUse, cap }: Lanes): string => `${inUse} of ${cap} lanes in use`

/** Asks whose row is not open on screen: closed, inside a folded epic group (absent means open for the first epic only), or on another tab. */
export function foldedAsks(epics: readonly Epic[], openTickets: Record<string, boolean>, openEpics: Record<string, boolean>, onTickets = true): number {
  const grouped = epics.length > 1
  return epics
    .flatMap((e, i) => e.tickets.filter((t) => t.state === 'Needs you').map((t) => !onTickets || !openTickets[t.id] || (grouped && !(openEpics[e.id] ?? i === 0))))
    .filter(Boolean).length
}

/** Activity line 1: the event in words, its ticket first. */
export function eventLine(ev: ActivityEvent): string {
  const d = ev.detail
  const id = ev.ticketId ? `${labelOf(ev.ticketId)} ` : ''
  switch (ev.type) {
    case 'Reviewer verdict': {
      const v = d?.verdict
      if (v?.state === 'changes requested') return `${id}Reviewer: Changes requested (${v.findings ?? 0})`
      return `${id}Reviewer: ${v?.state === 'approved' ? 'Approved' : 'Reviewing'}`
    }
    case 'Failed after retry':
      return `${id}Failed after Retry ${d?.retry?.count ?? 1} of ${d?.retry?.max ?? 1}`
    case 'PR opened':
      if (!d?.pr) return `${id}PR opened`
      return id ? `PR #${d.pr.number} opened for ${id.trim()}` : `PR #${d.pr.number} opened`
    case 'Merged':
      return `${id}Merged${d?.pr ? ` (PR #${d.pr.number})` : ''}`
    case 'Canceled':
      return `${id}Canceled`
    case 'Needs you':
      return id ? `${id}needs you` : `Epic ${labelOf(ev.epicId)} needs you`
    case 'Lane started':
      return `${id}Lane started`
    case 'Epic started':
      return `Epic ${labelOf(ev.epicId)} started`
  }
}

/** A run's Activity line 1; line 2 names the run. */
export function runEventLine(ev: RunActivityEvent): string {
  switch (ev.type) {
    case 'Step done':
    case 'Step started':
      return `${ev.type}: ${ev.step ?? ''}`
    case 'Split into lanes':
      return `Split into ${ev.lanes ?? 2} lanes`
    case 'Done':
      return ev.pr ? `Done: PR #${ev.pr.number} merged` : 'Done'
    default:
      return ev.type
  }
}
