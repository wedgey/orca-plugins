import type { ActivityDetail, ActivityEvent, Epic, LaneState } from '../model/types'

/** What the last read saw per ticket, kept in storage so a reload does not replay the log. */
export type Snapshot = Record<string, Record<string, { state: LaneState; started: boolean; prs: number[]; verdict: string | null }>>

export const MAX_EVENTS = 200

const snap = (e: Epic): Snapshot[string] =>
  Object.fromEntries(
    e.tickets.map((t) => [
      t.id,
      { state: t.state, started: t.startedAt !== null, prs: t.prs.map((p) => p.number), verdict: t.verdict ? `${t.verdict.state}·${t.verdict.findings}` : null }
    ])
  )

/** Pure: the events between the last snapshot and these epics, newest first, and the next snapshot. */
export function diffActivity(prev: Snapshot, epics: Epic[], at: string): { events: ActivityEvent[]; next: Snapshot } {
  const events: ActivityEvent[] = []
  const next: Snapshot = {}
  for (const e of epics) {
    next[e.id] = snap(e)
    const before = prev[e.id]
    if (!before) {
      events.push({ type: 'Epic started', epicId: e.id, ticketId: null, at: e.startedAt ?? at })
      continue
    }
    for (const t of e.tickets) {
      const was = before[t.id]
      const now = next[e.id][t.id]
      const add = (type: ActivityEvent['type'], detail?: ActivityDetail) => events.push({ type, epicId: e.id, ticketId: t.id, at, ...(detail && { detail }) })
      if (now.started && !was?.started) add('Lane started')
      const opened = t.prs.find((p) => !was?.prs.includes(p.number))
      if (opened) add('PR opened', { pr: { number: opened.number, url: opened.url } })
      if (now.verdict && now.verdict !== (was?.verdict ?? null)) add('Reviewer verdict', { verdict: t.verdict! })
      if (t.state !== was?.state) {
        if (t.state === 'Needs you') add('Needs you')
        if (t.state === 'Merged') add('Merged', t.prs[0] ? { pr: { number: t.prs[0].number, url: t.prs[0].url } } : undefined)
        if (t.state === 'Canceled') add('Canceled')
        if (t.state === 'Failed' && t.retry.count >= 1) add('Failed after retry', { retry: { count: t.retry.count, max: t.retry.max } })
      }
    }
  }
  for (const id of Object.keys(prev)) if (!next[id]) next[id] = prev[id]
  return { events: events.reverse(), next }
}

export const appendActivity = <T>(log: T[], events: T[]): T[] =>
  [...events, ...log].slice(0, MAX_EVENTS)
