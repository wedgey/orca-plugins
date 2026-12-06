import { assert, test } from 'orca/testing'
import { buildEpic, laneState, plannedProfile, STUCK_MS, type LaneInput } from './build'
import type { TrackerEpic, TrackerPr, TrackerTicket } from './github'
import type { OrcaRunState, OrcaWorker } from './orca'

const pr = (over: Partial<TrackerPr> = {}): TrackerPr => ({
  number: 10, url: 'https://github.com/acme/app/pull/10', state: 'Open',
  checks: { done: 2, total: 2, failing: 0, running: false }, review: null,
  createdAt: '2026-12-01T10:00:00Z', branch: 'feat/1', verdict: null, ...over
})
const lane = (over: Partial<Omit<LaneInput, 'ticket'>> & { ticket?: Partial<LaneInput['ticket']> } = {}): LaneInput => ({
  task: null, live: false, needsYou: false, idleMs: null, ...over,
  ticket: { open: true, prs: [], blockers: [], ...over.ticket }
})

test('Queued: no lane, nothing blocks it', () => assert.equal(laneState(lane()), 'Queued'))
test('Blocked: an open blocker', () => assert.equal(laneState(lane({ ticket: { blockers: ['acme/app#1'] } })), 'Blocked'))
test('Running: a live lane with recent output', () => assert.equal(laneState(lane({ live: true, idleMs: 60_000 })), 'Running'))
test('Stuck: a live lane silent for more than 30 min', () => {
  assert.equal(laneState(lane({ live: true, idleMs: STUCK_MS })), 'Running', 'exactly 30 min is not yet stuck')
  assert.equal(laneState(lane({ live: true, idleMs: STUCK_MS + 1 })), 'Stuck')
})
test('Needs you: an open question wins over a live lane and an open PR', () =>
  assert.equal(laneState(lane({ live: true, needsYou: true, ticket: { prs: [pr()] } })), 'Needs you'))
test('PR open: an open PR with no verdict, or a draft once the lane ends', () => {
  assert.equal(laneState(lane({ ticket: { prs: [pr({ review: 'Review required' })] } })), 'PR open')
  assert.equal(laneState(lane({ ticket: { prs: [pr({ state: 'Draft' })] } })), 'PR open')
  assert.equal(laneState(lane({ live: true, ticket: { prs: [pr({ state: 'Draft' })] } })), 'Running', 'a draft keeps its lane Running')
})
test('In review: the reviewer is reviewing or asked for changes', () => {
  assert.equal(laneState(lane({ ticket: { prs: [pr({ verdict: { state: 'reviewing', findings: null } })] } })), 'In review')
  assert.equal(laneState(lane({ ticket: { prs: [pr({ verdict: { state: 'changes requested', findings: 2 } })] } })), 'In review')
  assert.equal(laneState(lane({ ticket: { prs: [pr({ review: 'Changes requested' })] } })), 'In review')
})
test('Merge-ready: approved with green checks; running or failing checks hold it back', () => {
  const approved = { verdict: { state: 'approved', findings: null } } as const
  assert.equal(laneState(lane({ ticket: { prs: [pr(approved)] } })), 'Merge-ready')
  assert.equal(laneState(lane({ ticket: { prs: [pr({ review: 'Approved', checks: { done: 0, total: 0, failing: 0, running: false } })] } })), 'Merge-ready')
  assert.equal(laneState(lane({ ticket: { prs: [pr({ ...approved, checks: { done: 1, total: 2, failing: 0, running: true } })] } })), 'PR open')
  assert.equal(laneState(lane({ ticket: { prs: [pr({ ...approved, checks: { done: 2, total: 2, failing: 1, running: false } })] } })), 'PR open')
  assert.equal(laneState(lane({ ticket: { prs: [pr({ review: 'Approved', verdict: { state: 'reviewing', findings: null } })] } })), 'In review', 'the verdict wins')
})
test('Merged: a merged PR or a closed ticket', () => {
  assert.equal(laneState(lane({ ticket: { prs: [pr({ state: 'Merged' })] } })), 'Merged')
  assert.equal(laneState(lane({ ticket: { open: false } })), 'Merged')
})
test('Failed: the task failed, even with an open PR', () =>
  assert.equal(laneState(lane({ task: { status: 'failed' }, ticket: { prs: [pr()] } })), 'Failed'))

test('the planned profile is the spec line', () => {
  assert.deepEqual(plannedProfile('Build it.\nprofile: claude · claude-haiku-4-5 · low\n'), { agent: 'claude', model: 'claude-haiku-4-5', effort: 'low' })
  assert.equal(plannedProfile('no profile'), null)
})

// A run for ticket acme/app#1 (task "#1 ...") with the given lane tries, oldest first.
const NOW = Date.parse('2026-12-06T02:00:00Z')
const ticket = (over: Partial<TrackerTicket> = {}): TrackerTicket => ({
  id: 'acme/app#1', number: 1, title: 'One', url: 'https://github.com/acme/app/issues/1', open: true, blockers: [], prs: [], ...over
})
const tracker = (...tickets: TrackerTicket[]): TrackerEpic => ({ id: 'acme/app#9', title: 'Epic', url: 'https://github.com/acme/app/issues/9', kind: 'github', tickets })
const runOf = (tries: { live?: boolean; agent: string; attention?: string[]; lastOut?: number }[], status = 'dispatched', result: string | null = null): OrcaRunState => {
  const workers: OrcaWorker[] = tries.map((t, i) => ({ dispatchId: `ctx_${i}`, taskId: 'task_1', live: t.live ?? false, attention: t.attention ?? [], terminal: `term_${i}` }))
  return {
    run: { id: 'run_1', objective: 'https://github.com/acme/app/issues/9', coordinator: 'term_c', createdAt: '2026-12-06T01:00:00.000Z' },
    tasks: [{ id: 'task_1', title: '#1 One', spec: 'profile: claude · claude-haiku-4-5 · low', status, result, dispatchId: `ctx_${tries.length - 1}` }],
    workers,
    dispatches: Object.fromEntries(tries.map((t, i) => [`ctx_${i}`, { profile: { agent: t.agent, model: null, effort: null }, dispatchedAt: `2026-12-06T01:0${i + 1}:00.000Z`, paneKey: `pane_${i}` }])),
    asks: [],
    terminals: Object.fromEntries([['term_c', NOW], ...tries.map((t, i) => [`term_${i}`, t.lastOut ?? NOW])])
  }
}
const build = (run: OrcaRunState | null, ...tickets: TrackerTicket[]) =>
  buildEpic({ tracker: tracker(...(tickets.length ? tickets : [ticket()])), run, stored: undefined, now: NOW, cap: 3, lastReadAt: null, readError: null })

test('Retry 1 of 1: the second try counts, and the first-try profile stays', () => {
  const t = build(runOf([{ agent: 'haiku' }, { agent: 'sonnet', live: true }])).tickets[0]
  assert.deepEqual(t.retry, { count: 1, max: 1, firstProfile: { agent: 'haiku', model: null, effort: null } })
  assert.deepEqual(t.profile, { agent: 'sonnet', model: null, effort: null })
  assert.equal(t.planned, false)
  assert.equal(t.startedAt, '2026-12-06T01:01:00.000Z')
  assert.equal(t.state, 'Running')
  assert.equal(t.hasSession, true)
})

test('Stuck through buildEpic: 31 min since the lane last printed', () => {
  const t = build(runOf([{ agent: 'a', live: true, lastOut: NOW - 31 * 60_000 }])).tickets[0]
  assert.equal(t.state, 'Stuck')
  assert.equal(t.lastActivityAt, new Date(NOW - 31 * 60_000).toISOString())
})

test('a task with no lane yet shows the planned profile', () => {
  const run = runOf([])
  const t = build(run).tickets[0]
  assert.deepEqual(t.profile, { agent: 'claude', model: 'claude-haiku-4-5', effort: 'low' })
  assert.equal(t.planned, true)
  assert.equal(t.hasSession, false)
  assert.equal(t.state, 'Queued')
})

test('a failed task carries its result as the error', () => {
  const t = build(runOf([{ agent: 'a' }, { agent: 'b' }], 'failed', 'tests never passed')).tickets[0]
  assert.equal(t.state, 'Failed')
  assert.equal(t.error, 'tests never passed')
})

test('Needs you: an asking lane shows its newest question, replyable through the coordinator', () => {
  const run = runOf([{ agent: 'a', live: true, attention: ['input'] }])
  run.asks = [
    { kind: 'question', id: 'm1', dispatchId: 'ctx_0', text: 'old?', at: '2026-12-06T01:10:00.000Z' },
    { kind: 'question', id: 'm2', dispatchId: 'ctx_0', text: 'new?', at: '2026-12-06T01:20:00.000Z' }
  ]
  const t = build(run).tickets[0]
  assert.equal(t.state, 'Needs you')
  assert.deepEqual(t.question, { text: 'new?', askedAt: '2026-12-06T01:20:00.000Z', replySupported: true })
  run.run.coordinator = null
  assert.equal(build(run).tickets[0].question!.replySupported, false)
})

test('Needs you: only an approval whose newest message is open counts, and it cannot be replied to', () => {
  const run = runOf([{ agent: 'a', live: true }])
  const ask = (open: boolean, at: string) => ({ kind: 'approval' as const, id: at, dispatchId: 'ctx_0', approvalId: 'apr_1', open, text: 'Stop hook', at })
  run.asks = [ask(true, '2026-12-06T01:36:04.000Z'), ask(false, '2026-12-06T01:38:06.000Z')]
  assert.equal(build(run).tickets[0].question, null, 'answered later')
  run.asks = [ask(true, '2026-12-06T01:36:04.000Z')]
  assert.deepEqual(build(run).tickets[0].question, { text: 'Stop hook', askedAt: '2026-12-06T01:36:04.000Z', replySupported: false })
})

test('epic end: done, merge-ready, failed, stopped and running', () => {
  const merged = ticket({ open: false })
  const ready = ticket({ id: 'acme/app#2', number: 2, prs: [pr({ verdict: { state: 'approved', findings: 0 } })] })
  assert.equal(build(null, merged).end, 'done')
  const mr = build(null, merged, ready)
  assert.equal(mr.end, 'merge-ready')
  assert.deepEqual(mr.mergeReadyPrs, [{ number: 10, url: 'https://github.com/acme/app/pull/10', ticketId: 'acme/app#2' }])
  const failed = build(runOf([{ agent: 'a' }], 'failed'))
  assert.equal(failed.end, 'failed')
  assert.deepEqual(failed.failed, { ticketId: 'acme/app#1' })
  const stopped = runOf([{ agent: 'a' }])
  delete stopped.terminals.term_c
  assert.equal(build(stopped).end, 'stopped')
  assert.equal(build(stopped).hasOrchestrator, false)
  const running = build(runOf([{ agent: 'a', live: true }]))
  assert.equal(running.end, 'running')
  assert.equal(running.hasOrchestrator, true)
  assert.equal(running.startedBy, 'prompt')
  assert.equal(running.startedAt, '2026-12-06T01:00:00.000Z')
})

test('the epic counts come from countEpic', () => {
  const e = build(runOf([{ agent: 'a', live: true }]), ticket(), ticket({ id: 'acme/app#2', number: 2, open: false }), ticket({ id: 'acme/app#3', number: 3, blockers: ['acme/app#1'] }))
  assert.deepEqual(e.counts, { merged: 1, total: 3, mergeReady: 0, needsYou: 0, stuck: 0, failed: 0, activeLanes: 1, cap: 3 })
})
