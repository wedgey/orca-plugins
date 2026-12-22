import { assert, test } from 'orca/testing'
import type { Epic, Ticket } from '../model/types'
import { appendActivity, diffActivity, MAX_EVENTS } from './activity'

const T0 = '2026-12-06T01:00:00.000Z'
const AT = '2026-12-06T02:00:00.000Z'
const tk = (over: Partial<Ticket> = {}): Ticket => ({
  id: 'acme/app#1', number: 1, title: 'One', url: '', state: 'Queued', profile: null, planned: false,
  retry: { count: 0, max: 1, firstProfile: null, firstError: null }, prs: [], verdict: null, blockers: [], branch: null,
  startedAt: null, lastActivityAt: null, error: null, hasSession: false, holdsLane: false, question: null, agent: null, ...over
})
const epic = (...tickets: Ticket[]): Epic => ({
  id: 'acme/app#9', title: 'Epic', url: '', source: { kind: 'github' },
  counts: { merged: 0, total: 0, mergeReady: 0, needsYou: 0, stuck: 0, failed: 0, activeLanes: 0, cap: 3 },
  startedAt: T0, startedBy: 'prompt', hasOrchestrator: true, end: 'running', mergeReadyPrs: [], failed: null,
  lastReadAt: null, readError: null, tickets
})
const pr = { number: 10, url: '', state: 'Open' as const, checks: { done: 0, total: 0, failing: 0, running: false }, review: null }

test('a new epic logs Epic started at its start time and seeds its tickets without replaying them', () => {
  const { events, next } = diffActivity({}, [epic(tk({ state: 'Merged', prs: [pr] }))], AT)
  assert.deepEqual(events, [{ type: 'Epic started', epicId: 'acme/app#9', ticketId: null, at: T0 }])
  assert.equal(diffActivity(next, [epic(tk({ state: 'Merged', prs: [pr] }))], AT).events.length, 0)
})

test('each change logs its event once, newest first', () => {
  const { next } = diffActivity({}, [epic(tk())], AT)
  const one = (t: Ticket) => diffActivity(next, [epic(t)], AT).events.map((e) => e.type)
  assert.deepEqual(one(tk({ state: 'Running', startedAt: T0 })), ['Lane started'])
  assert.deepEqual(one(tk({ state: 'Needs you', startedAt: T0 })), ['Needs you', 'Lane started'])
  assert.deepEqual(one(tk({ state: 'PR open', prs: [pr] })), ['PR opened'])
  assert.deepEqual(one(tk({ state: 'In review', verdict: { state: 'reviewing', findings: null } })), ['Reviewer verdict'])
  assert.deepEqual(one(tk({ state: 'Merged' })), ['Merged'])
  assert.deepEqual(one(tk({ state: 'Failed' })), [], 'a first-try failure is retried, not logged')
  assert.deepEqual(one(tk({ state: 'Failed', retry: { count: 1, max: 1, firstProfile: null, firstError: null } })), ['Failed after retry'])
})

test('a changed verdict logs again; an epic missing from a read keeps its snapshot', () => {
  const reviewing = tk({ verdict: { state: 'reviewing', findings: null } })
  const { next } = diffActivity({}, [epic(reviewing)], AT)
  assert.deepEqual(diffActivity(next, [epic(tk({ verdict: { state: 'approved', findings: 0 } }))], AT).events.map((e) => e.type), ['Reviewer verdict'])
  assert.deepEqual(diffActivity(next, [], AT).next, next)
})

test('the log keeps the newest 200 events', () => {
  const e = (i: number) => ({ type: 'Merged' as const, epicId: 'x', ticketId: String(i), at: AT })
  const log = appendActivity(Array.from({ length: MAX_EVENTS }, (_, i) => e(i)), [e(-1)])
  assert.equal(log.length, MAX_EVENTS)
  assert.equal(log[0].ticketId, '-1')
  assert.equal(log.at(-1)!.ticketId, String(MAX_EVENTS - 2))
})

test('an event keeps what the ticket showed at the time', () => {
  const { next } = diffActivity({}, [epic(tk())], AT)
  const [ev] = diffActivity(next, [epic(tk({ verdict: { state: 'changes requested', findings: 2 } }))], AT).events
  assert.deepEqual(ev.detail, { verdict: { state: 'changes requested', findings: 2 } })
  const [opened] = diffActivity(next, [epic(tk({ state: 'PR open', prs: [pr] }))], AT).events
  assert.deepEqual(opened.detail, { pr: { number: 10, url: '' } })
})

test('a ticket that turns Canceled logs Canceled once', () => {
  const { next } = diffActivity({}, [epic(tk())], AT)
  const { events, next: after } = diffActivity(next, [epic(tk({ state: 'Canceled' }))], AT)
  assert.deepEqual(events.map((e) => [e.type, e.ticketId]), [['Canceled', 'acme/app#1']])
  assert.equal(diffActivity(after, [epic(tk({ state: 'Canceled' }))], AT).events.length, 0)
})
