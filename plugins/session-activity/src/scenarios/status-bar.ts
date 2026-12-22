import type { CheckScenario } from 'orca/testing'
import { countEpic } from '../model/count'
import type { Epic, LaneState, Model } from '../model/types'
import { epic, ticket } from './shell-fixtures'

/** One title per number in every scenario; ticket-row.ts draws the same numbers with the same titles. */
const TITLES: Record<number, string> = {
  1103: 'Order history: list and detail', 1104: 'Order list page', 1105: 'Order details', 1106: 'Order totals chart', 1107: 'Empty and error states',
  1108: 'Returns editor', 1109: 'Copy and message keys', 1110: 'Reorder from history', 1111: 'Export to CSV', 1112: 'Seed data for e2e',
  1140: 'Cart undo changes', 1141: 'Invoice list', 1142: 'Payment methods', 1143: 'Receipts'
}
export const titleOf = (n: number) => TITLES[n] ?? `Ticket ${n}`

/** `n` tickets of epic `number`: the given states first, then Merged to fill `merged`, then Queued up to `total`. */
export function epicWith(number: number, total: number, merged: number, states: LaneState[] = [], extra: Partial<Epic> = {}): Epic {
  const base = number
  const all: LaneState[] = [...states, ...Array<LaneState>(merged).fill('Merged')]
  while (all.length < total) all.push('Queued')
  const tickets = all.map((s, i) =>
    ticket(number, base + i + 1, titleOf(base + i + 1), s, s === 'Needs you' ? { question: { text: 'Which way?', askedAt: '2026-12-06T10:00:00Z', replySupported: true } } : s === 'Failed' ? { error: 'check failed twice' } : {})
  )
  return epic(number, TITLES[number] ?? `Epic ${number}`, tickets, { counts: countEpic(tickets, 3), ...extra })
}

const one = (e: Epic): Model => ({ epics: [e], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] })
const two = (a: Epic, b: Epic): Model => ({ epics: [a, b], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] })
const serve = (m: Model): CheckScenario => ({ requests: { 'epics.get': m } })

/**
 * A check frame renders the panel only: the status-bar item and notifications are drawn by the host from the worker, so their proof is the
 * mountWorker tests and the Mac steps in the PR. Each scenario feeds the model that produces the named item or notification.
 */
export const statusBar: Record<string, CheckScenario> = {
  'status-single-accent': serve(one(epicWith(1103, 9, 1, ['Running']))),
  'status-single-needs-you': serve(one(epicWith(1103, 9, 1, ['Needs you']))),
  'status-single-failed': serve(one(epicWith(1103, 9, 1, ['Failed']))),
  'status-single-merge-ready': serve(one(epicWith(1103, 9, 7, ['Merge-ready']))),
  'status-single-done': serve(one(epicWith(1103, 9, 9, [], { end: 'done' }))),
  'status-two-needs-you': serve(two(epicWith(1103, 9, 1, ['Needs you']), epicWith(1140, 3, 0, ['Running']))),
  'status-two-failed': serve(two(epicWith(1103, 9, 1, ['Failed']), epicWith(1140, 3, 0, ['Running']))),
  'status-two-accent': serve(two(epicWith(1103, 9, 1, ['Running']), epicWith(1140, 3, 1, ['Running']))),
  'status-two-done': serve(two(epicWith(1103, 9, 9, [], { end: 'done' }), epicWith(1140, 3, 3, [], { end: 'done' }))),
  'status-no-epic': serve({ epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }),
  'notification-needs-you': serve(one(epicWith(1103, 9, 1, ['Needs you']))),
  'notification-failed': serve(one(epicWith(1103, 9, 1, ['Failed']))),
  'notification-epic-done': serve(one(epicWith(1103, 9, 9, [], { end: 'done' })))
}
