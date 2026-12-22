import type { CheckScenario } from 'orca/testing'
import type { Epic, Model, Ticket } from '../model/types'
import { epicWith, titleOf } from './status-bar'
import { epic, epicA, ticket } from './shell-fixtures'

const id = (n: number) => `wedgey/orca-plugins#${n}`
const pr = (n: number) => `https://github.com/wedgey/orca-plugins/pull/${n}`
const serve = (...epics: Epic[]): CheckScenario => ({ requests: { 'epics.get': { epics, runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } satisfies Model } })
const open = (epicId: string): CheckScenario['persisted'] => ({ plugin: { 'open-epics': { [epicId]: true } } })

const patch = (e: Epic, number: number, extra: Partial<Ticket>): Epic => ({ ...e, tickets: e.tickets.map((t) => (t.number === number ? { ...t, ...extra } : t)) })

export const allMerged = (): Epic => epicWith(1103, 9, 9, [], { end: 'done' })

export const mergeReady = (): Epic =>
  epicWith(1103, 9, 7, ['Merge-ready', 'Merge-ready'], {
    end: 'merge-ready',
    mergeReadyPrs: [{ number: 1119, url: pr(1119), ticketId: id(1104) }, { number: 1116, url: pr(1116), ticketId: id(1105) }]
  })

/** Ticket #1112 failed and its PR #1117 is open; the other eight merged. */
export const endedFailed = (): Epic =>
  patch(epicWith(1103, 9, 0, [...Array<'Merged'>(8).fill('Merged'), 'Failed'], { end: 'failed', failed: { ticketId: id(1112) } }), 1112, {
    hasSession: true,
    prs: [{ number: 1117, url: pr(1117), state: 'Open', checks: { done: 3, total: 3, failing: 1, running: false }, review: null }]
  })

const doneB = (): Epic => epic(1140, 'Cart undo changes', [1141, 1142, 1143].map((n) => ticket(1140, n, titleOf(n), 'Merged')), { end: 'done' })
const endedB = (): Epic => epic(1140, 'Cart undo changes', [ticket(1140, 1141, 'Invoice list', 'Merged'), ticket(1140, 1142, 'Payment methods', 'Merged'), ticket(1140, 1143, 'Receipts', 'Failed', { error: 'check failed twice' })], { end: 'failed', failed: { ticketId: id(1143) } })

export const readError = (): Epic => ({ ...epicA(), readError: { source: 'github', message: 'HTTP 502' }, lastReadAt: new Date(Date.now() - 4 * 60_000).toISOString() })

export const epicEnd: Record<string, CheckScenario> = {
  'end-all-merged': serve(allMerged()),
  'end-merge-ready': serve(mergeReady()),
  'end-failed': serve(endedFailed()),
  'end-folded-done': serve(epicA(), doneB()),
  'end-done-open': { ...serve(epicA(), doneB()), persisted: open(id(1140)) },
  'end-stopped': serve(epicWith(1103, 9, 4, [], { end: 'stopped' })),
  'end-ended-folded': serve(epicA(), endedB()),
  'read-error': serve(readError())
}

export { doneB, endedB }
