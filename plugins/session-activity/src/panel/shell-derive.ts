// Pure reads of the model for the shell: no components, so each is a unit test.
import type { IconName, Tone } from 'orca'
import type { ActivityEvent, Epic, LaneState, Profile, Ticket } from '../model/types'

/** `owner/repo#1103` -> `1103`. */
export const numberOf = (id: string): string => id.slice(id.lastIndexOf('#') + 1)
/** The worker titles a placeholder epic with its id until the first read lands. */
export const epicTitle = (e: Epic): string => (e.title && e.title !== e.id ? `#${numberOf(e.id)} ${e.title}` : `#${numberOf(e.id)}`)

const FOLDED: Partial<Record<Epic['end'], string>> = { done: 'done', failed: 'ended', stopped: 'stopped' }
/** A finished epic's folded title ends in its state, so it reads without opening. */
export const foldedTitle = (e: Epic): string => (FOLDED[e.end] ? `${epicTitle(e)} · ${FOLDED[e.end]}` : epicTitle(e))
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
  ({ 'Needs you': 'warning', Failed: 'danger', Stuck: 'warning', Merged: 'success', 'Merge-ready': 'success', Running: 'accent', 'In review': 'accent', 'PR open': 'accent', Queued: 'neutral', Blocked: 'neutral' })[s] as Tone

export function laneStateLine(t: Ticket, now: number): string | null {
  if (t.state === 'Needs you') return 'keeps its lane while it waits'
  if (t.verdict?.state === 'changes requested' && t.verdict.findings) {
    return `fixing ${t.verdict.findings} review comment${t.verdict.findings === 1 ? '' : 's'}`
  }
  return t.lastActivityAt ? `last activity ${ago(t.lastActivityAt, now)} ago` : null
}

export type EventLine = { title: string; icon: IconName; pr: { number: number; url: string } | null }

export function eventLine(ev: ActivityEvent): EventLine {
  const d = ev.detail
  const pr = d?.pr ?? null
  switch (ev.type) {
    case 'Reviewer verdict': {
      const v = d?.verdict
      if (v?.state === 'changes requested') return { title: `Changes requested (${v.findings ?? 0})`, icon: 'flag', pr: null }
      return { title: v?.state === 'approved' ? 'Reviewer: Approved' : 'Reviewer: Reviewing', icon: 'check', pr: null }
    }
    case 'Failed after retry':
      return { title: `Failed after Retry ${d?.retry?.count ?? 1} of ${d?.retry?.max ?? 1}`, icon: 'error', pr: null }
    case 'PR opened':
      return { title: ev.type, icon: 'branch', pr }
    case 'Merged':
      return { title: ev.type, icon: 'check', pr }
    case 'Needs you':
      return { title: ev.type, icon: 'warning', pr: null }
    case 'Lane started':
      return { title: ev.type, icon: 'play', pr: null }
    case 'Epic started':
      return { title: ev.type, icon: 'rocket', pr: null }
  }
}
