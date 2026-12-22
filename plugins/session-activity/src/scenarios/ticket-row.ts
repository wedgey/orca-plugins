// One scenario per drawn row state (open), its folded twin, and the folded strip the panel shoots at 350 and 220.
import type { CheckScenario } from 'orca/testing'
import { countEpic } from '../model/count'
import type { Checks, Epic, LaneState, Profile, PullRequest, Ticket } from '../model/types'
import { epic, ticket } from './shell-fixtures'

const mins = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
const profile = (model: string, effort: string): Profile => ({ agent: 'claude', model: `${model} 5.5`, effort })
const sonnet = profile('sonnet', 'medium')
const opus = profile('opus', 'high')
const haiku = profile('haiku', 'low')
const ok = (n: number): Checks => ({ done: n, total: n, failing: 0, running: false })
const pr = (number: number, state: PullRequest['state'], checks: Checks, review: PullRequest['review'] = null): PullRequest => ({ number, url: `https://github.com/wedgey/orca-plugins/pull/${number}`, state, checks, review })
const idOf = (n: number) => `wedgey/orca-plugins#${n}`
const row = (n: number, title: string, state: LaneState, extra: Partial<Ticket>) => ticket(1103, n, title, state, { profile: opus, ...extra })

/** The thirteen states of L5, with the data the board draws, and a ticket with subtasks. */
export const rows: Record<string, Ticket> = {
  queued: row(1109, 'Copy and message keys', 'Queued', { profile: haiku, planned: true }),
  blocked: row(1108, 'Returns editor', 'Blocked', { profile: null, blockers: [idOf(1105), idOf(1106)] }),
  running: row(1106, 'Order totals chart', 'Running', { startedAt: mins(18), lastActivityAt: mins(1), branch: 'wedgey/1106-order-totals' }),
  'retry-running': row(1112, 'Seed data for e2e', 'Running', { startedAt: mins(0), lastActivityAt: mins(0), branch: 'wedgey/1112-seed-data', retry: { count: 1, max: 1, firstProfile: sonnet, firstError: 'Seed script times out after 120 s on the CI runner.' } }),
  'needs-you': row(1107, 'Empty and error states', 'Needs you', { profile: sonnet, question: { text: 'Which empty state?', askedAt: mins(6), replySupported: true } }),
  'pr-open': row(1114, 'Route and nav entry', 'PR open', { profile: haiku, prs: [pr(1115, 'Open', { done: 0, total: 8, failing: 0, running: true })] }),
  'in-review-two-prs': row(1105, 'Order details', 'In review', { profile: sonnet, branch: 'wedgey/1105-order-detail', verdict: { state: 'changes requested', findings: 2 }, prs: [pr(1118, 'Merged', ok(6), 'Approved'), pr(1116, 'Open', ok(12), 'Changes requested')] }),
  'checks-failing': row(1105, 'Order details', 'PR open', { profile: sonnet, branch: 'wedgey/1105-order-detail', prs: [pr(1116, 'Open', { done: 9, total: 12, failing: 1, running: true })] }),
  'review-required': row(1114, 'Route and nav entry', 'In review', { profile: haiku, verdict: { state: 'reviewing', findings: null }, prs: [pr(1115, 'Open', ok(8), 'Review required')] }),
  'merge-ready': row(1114, 'Route and nav entry', 'Merge-ready', { profile: haiku, verdict: { state: 'approved', findings: null }, prs: [pr(1115, 'Open', ok(8), 'Approved')] }),
  subtasks: row(1106, 'Order totals chart', 'Running', {
    startedAt: mins(18),
    lastActivityAt: mins(1),
    subtasks: [
      { id: idOf(1121), title: 'Query the totals', url: 'https://github.com/wedgey/orca-plugins/issues/1121', state: 'Done', pr: null },
      { id: idOf(1122), title: 'Draw the chart', url: 'https://github.com/wedgey/orca-plugins/issues/1122', state: 'Doing', pr: pr(1130, 'Draft', ok(3)) },
      { id: idOf(1123), title: 'Empty state', url: 'https://github.com/wedgey/orca-plugins/issues/1123', state: 'To do', pr: null },
      { id: idOf(1124), title: 'Export to CSV', url: 'https://github.com/wedgey/orca-plugins/issues/1124', state: 'Canceled', pr: null }
    ]
  }),
  merged: row(1104, 'Order list page', 'Merged', { profile: sonnet, lastActivityAt: mins(41), prs: [pr(1119, 'Merged', ok(14), 'Approved')] }),
  failed: row(1112, 'Seed data for e2e', 'Failed', { hasSession: true, branch: 'wedgey/1112-seed-data', error: 'Seed script times out after 120 s on the CI runner.', retry: { count: 1, max: 1, firstProfile: sonnet, firstError: null }, prs: [pr(1117, 'Draft', { done: 3, total: 5, failing: 2, running: false })] }),
  stuck: row(1106, 'Order totals chart', 'Stuck', { hasSession: true, startedAt: mins(52), lastActivityAt: mins(34), branch: 'wedgey/1106-order-totals' })
}

/** #1103 has 9 tickets in every scenario: the rows a scenario draws, and Queued tickets it does not draw. */
const EPIC_SIZE = 9
const unseen = (n: number) => Array.from({ length: Math.max(0, EPIC_SIZE - n) }, () => ({ state: 'Queued' as LaneState, holdsLane: false }))
export const epicWith = (tickets: Ticket[]): Epic =>
  epic(1103, 'Order history: list and detail', tickets, { counts: countEpic([...tickets, ...unseen(tickets.length)], 3) })

const serve = (tickets: Ticket[], open: boolean): CheckScenario => ({
  requests: { 'epics.get': { epics: [epicWith(tickets)], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } },
  persisted: { plugin: { 'open-tickets': Object.fromEntries(tickets.map((t) => [t.id, open])) } }
})

// The strip keeps the board numbers (L1), so it takes one state per number.
const endToEnd = row(1113, 'End-to-end spec', 'Blocked', { profile: null, blockers: [idOf(1107), idOf(1108)] })
const strip = [rows.merged, rows['in-review-two-prs'], rows.running, rows['needs-you'], rows.blocked, rows.queued, rows.failed, endToEnd, { ...rows['merge-ready'], holdsLane: false }]

export const ticketRow: Record<string, CheckScenario> = {
  ...Object.fromEntries(Object.entries(rows).flatMap(([name, t]) => [[`row-${name}`, serve([t], true)], [`row-${name}-folded`, serve([t], false)]])),
  'row-running-details': { ...serve([rows.running], true), persisted: { plugin: { 'open-tickets': { [rows.running.id]: true }, 'open-details': { [rows.running.id]: true } } } },
  'row-failed-220': serve([rows.failed], true),
  'row-folded-350': serve(strip, false),
  'row-folded-220': serve(strip, false)
}
