import { assert, test } from 'orca/testing'
import { APPROVAL_SLACK_MS, buildEpic, laneOf, laneState, plannedProfile, STUCK_MS, type LaneInput, subtaskState } from './build'
import type { TrackerEpic, TrackerPr, TrackerTicket } from './github'
import type { OrcaRunState, OrcaWorker } from './orca'

const pr = (over: Partial<TrackerPr> = {}): TrackerPr => ({
  number: 10, url: 'https://github.com/acme/app/pull/10', state: 'Open',
  checks: { done: 2, total: 2, failing: 0, running: false }, review: null,
  createdAt: '2026-12-01T10:00:00Z', branch: 'feat/1', verdict: null, ...over
})
const lane = (over: Partial<Omit<LaneInput, 'ticket'>> & { ticket?: Partial<LaneInput['ticket']> } = {}): LaneInput => ({
  task: null, tries: 0, live: false, needsYou: false, idleMs: null, ...over,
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
test('In review: a lane that reported done on an open ticket with no PR is not Queued again', () => {
  const task = { status: 'completed' } as LaneInput['task']
  assert.equal(laneState(lane({ task })), 'In review')
  assert.equal(laneState(lane({ task, live: true })), 'Running', 'a later agent works there')
})
test('laneOf: a title that starts with the number and a colon names the ticket; a bare count does not', () => {
  const run = (title: string) => ({ tasks: [{ id: 't', title, parentId: null }], workers: [], dispatches: {} }) as unknown as OrcaRunState
  const of = (title: string) => laneOf(run(title), { id: 'acme/app#12', number: 12 }).task?.id ?? null
  assert.deepEqual(['#12', '12: store all', 'Review of #12', '12 fixes', 'Fix 12: x'].map(of), ['t', 't', 't', null, null])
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
test('a merged PR with a newer open PR is not Merged', () => {
  const merged = pr({ number: 9, state: 'Merged' })
  const newer = pr({ number: 11, verdict: { state: 'changes requested', findings: 2 } })
  assert.equal(laneState(lane({ ticket: { prs: [newer, merged] } })), 'In review')
  assert.equal(laneState(lane({ ticket: { prs: [merged, pr({ number: 8, state: 'Closed' })] } })), 'Merged')
})
test('a Closed PR is not a lane: the open PR alone decides, and a Closed-only ticket is Queued or Running', () => {
  const closed = pr({ number: 8, state: 'Closed' })
  assert.equal(laneState(lane({ ticket: { prs: [pr({ number: 11 }), closed] } })), 'PR open')
  assert.equal(laneState(lane({ ticket: { prs: [closed] } })), 'Queued')
  assert.equal(laneState(lane({ live: true, idleMs: 60_000, ticket: { prs: [closed] } })), 'Running')
})
test('Failed: the task failed after its retry, even with an open PR', () =>
  assert.equal(laneState(lane({ task: { status: 'failed' }, tries: 2, ticket: { prs: [pr()] } })), 'Failed'))
test('a first failed try is not Failed while its retry is pending', () => {
  assert.equal(laneState(lane({ task: { status: 'failed' }, tries: 1 })), 'Queued')
  assert.equal(laneState(lane({ task: { status: 'failed' }, tries: 1, ticket: { prs: [pr()] } })), 'PR open')
})
test('Stuck: a live, silent lane is Stuck even with an open PR', () => {
  assert.equal(laneState(lane({ live: true, idleMs: STUCK_MS + 1, ticket: { prs: [pr()] } })), 'Stuck')
  assert.equal(laneState(lane({ live: true, idleMs: 60_000, ticket: { prs: [pr({ verdict: { state: 'reviewing', findings: null } })] } })), 'In review')
})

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
const runOf = (tries: { live?: boolean; agent: string; attention?: string[]; lastOut?: number; failure?: string }[], status = 'dispatched', result: string | null = null): OrcaRunState => {
  const workers: OrcaWorker[] = tries.map((t, i) => ({ dispatchId: `ctx_${i}`, taskId: 'task_1', live: t.live ?? false, attention: t.attention ?? [], terminal: `term_${i}` }))
  return {
    run: { id: 'run_1', objective: 'https://github.com/acme/app/issues/9', coordinator: 'term_c', createdAt: '2026-12-06T01:00:00.000Z' },
    tasks: [{ id: 'task_1', title: '#1 One', spec: 'profile: claude · claude-haiku-4-5 · low', status, result, dispatchId: `ctx_${tries.length - 1}` }],
    workers,
    dispatches: Object.fromEntries(tries.map((t, i) => [`ctx_${i}`, { profile: { agent: t.agent, model: null, effort: null }, dispatchedAt: `2026-12-06T01:0${i + 1}:00.000Z`, paneKey: `pane_${i}`, failure: t.failure ?? null }])),
    asks: [],
    terminals: Object.fromEntries([['term_c', NOW], ...tries.map((t, i) => [`term_${i}`, t.lastOut ?? NOW])])
  }
}
const build = (run: OrcaRunState | null, ...tickets: TrackerTicket[]) =>
  buildEpic({ tracker: tracker(...(tickets.length ? tickets : [ticket()])), run, stored: undefined, sessions: new Set(), now: NOW, cap: 3, lastReadAt: null, readError: null })

test('Retry 1 of 1: the second try counts, and the first-try profile stays', () => {
  const t = build(runOf([{ agent: 'haiku', failure: 'stopped' }, { agent: 'sonnet', live: true }])).tickets[0]
  assert.deepEqual(t.retry, { count: 1, max: 1, firstProfile: { agent: 'haiku', model: null, effort: null }, firstError: 'stopped' })
  assert.deepEqual(t.profile, { agent: 'sonnet', model: null, effort: null })
  assert.equal(t.planned, false)
  assert.equal(t.startedAt, '2026-12-06T01:01:00.000Z')
  assert.equal(t.state, 'Running')
  assert.equal(t.hasSession, true)
  assert.equal(t.holdsLane, true)
})

test('a first failed try shows its reason while the retry is pending', () => {
  const t = build(runOf([{ agent: 'a' }], 'failed', 'seed script timed out')).tickets[0]
  assert.equal(t.state, 'Queued')
  assert.equal(t.error, null)
  assert.deepEqual(t.retry, { count: 0, max: 1, firstProfile: null, firstError: 'seed script timed out' })
  assert.equal(t.holdsLane, false)
})

test('a single stopped try shows the task result first, then the dispatch failure', () => {
  const stopped = build(runOf([{ agent: 'a', failure: 'stopped' }])).tickets[0]
  assert.equal(stopped.retry.firstError, 'stopped')
  const both = build(runOf([{ agent: 'a', failure: 'stopped' }], 'failed', 'seed script timed out')).tickets[0]
  assert.equal(both.retry.firstError, 'seed script timed out')
  const done = build(runOf([{ agent: 'a', failure: 'exited' }], 'completed', 'PR #12 merge-ready')).tickets[0]
  assert.equal(done.retry.firstError, null, 'a lane that finished its task and exited did not fail')
})

test('a try that Orca recovery abandoned after a crash is not a failed try', async () => {
  const lost = { agent: 'haiku', failure: 'The assigned worker terminal is no longer live after orchestration recovery.', attention: ['failure', 'interruption', 'unverifiable'] }
  const t = build(runOf([lost, { agent: 'sonnet', live: true }])).tickets[0]
  assert.deepEqual(t.retry, { count: 0, max: 1, firstProfile: null, firstError: null })
  assert.equal(t.state, 'Running')
  assert.equal(t.startedAt, '2026-12-06T01:01:00.000Z', 'the lane started with the lost try')
  const real = build(runOf([lost, { agent: 'haiku', failure: 'stopped' }, { agent: 'sonnet', live: true }])).tickets[0]
  assert.deepEqual(real.retry, { count: 1, max: 1, firstProfile: { agent: 'haiku', model: null, effort: null }, firstError: 'stopped' })
  const spent = build(runOf([lost, { agent: 'haiku', failure: 'stopped' }], 'failed', 'seed script timed out')).tickets[0]
  assert.notEqual(spent.state, 'Failed', 'a lost try does not use up the retry')
})

test('hasSession: the lane terminal is open, or a session is stored for its pane', () => {
  const run = runOf([{ agent: 'a' }])
  delete run.terminals.term_0
  const epic = (sessions: Set<string>) =>
    buildEpic({ tracker: tracker(ticket()), run, stored: undefined, sessions, now: NOW, cap: 3, lastReadAt: null, readError: null }).tickets[0]
  assert.equal(epic(new Set()).hasSession, false)
  assert.equal(epic(new Set(['pane_0'])).hasSession, true)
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
  const t = build(runOf([{ agent: 'a', failure: 'stopped' }, { agent: 'b' }], 'failed', 'tests never passed')).tickets[0]
  assert.equal(t.state, 'Failed')
  assert.equal(t.error, 'tests never passed')
  assert.equal(t.retry.firstError, 'stopped')
})

test('Needs you: an asking lane whose coordinator is gone shows its newest question, replyable through the coordinator', () => {
  const run = runOf([{ agent: 'a', live: true, attention: ['input'] }])
  delete run.terminals.term_c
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

test('Needs you: only the current try\'s question counts', () => {
  const run = runOf([{ agent: 'a' }, { agent: 'b', live: true, attention: ['input'] }])
  run.asks = [{ kind: 'question', id: 'm1', dispatchId: 'ctx_0', text: 'first try?', at: '2026-12-06T01:30:00.000Z' }]
  assert.equal(build(run).tickets[0].question, null)
  assert.equal(build(run).tickets[0].state, 'Running')
})

test('a question to a live coordinator is the coordinator\'s to answer, not Needs you', () => {
  const run = runOf([{ agent: 'a', live: true, attention: ['input'] }])
  run.asks = [{ kind: 'question', id: 'm1', dispatchId: 'ctx_0', text: 'Which API?', at: '2026-12-06T01:10:00.000Z' }]
  const t = build(run).tickets[0]
  assert.equal(t.question, null)
  assert.equal(t.state, 'Running')
})

test('an open approval clears once the lane\'s agent left its wait, entered a later one, or the lane stopped; no agent record keeps it', () => {
  const asked = '2026-12-06T01:36:04.000Z'
  const run = runOf([{ agent: 'a', live: true }])
  run.asks = [{ kind: 'approval', id: 'e1', dispatchId: 'ctx_0', approvalId: 'apr_1', open: true, text: 'Allow Bash?', at: asked }]
  const agent = (state: string, updatedAt: number) => ({ pane_0: { state, message: null, updatedAt } })
  assert.equal(build(run).tickets[0].state, 'Needs you', 'no agent record')
  run.agents = agent('waiting', Date.parse(asked) + 531)
  assert.equal(build(run).tickets[0].state, 'Needs you', 'still at the prompt it raised')
  run.agents = agent('waiting', Date.parse(asked) + APPROVAL_SLACK_MS)
  assert.equal(build(run).tickets[0].state, 'Needs you', 'entered within the slack')
  run.agents = agent('waiting', Date.parse(asked) + APPROVAL_SLACK_MS + 1)
  assert.equal(build(run).tickets[0].question, null, 'a later wait')
  run.agents = agent('working', Date.parse(asked) + 2000)
  assert.equal(build(run).tickets[0].question, null, 'granted in the terminal, back to work')
  assert.equal(build(run).tickets[0].state, 'Running')
  run.agents = undefined
  run.workers[0].live = false
  assert.equal(build(run).tickets[0].question, null, 'the dispatch is not live')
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
  const failed = build(runOf([{ agent: 'a' }, { agent: 'b' }], 'failed'))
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
  const removed = buildEpic({ tracker: tracker(ticket()), run: runOf([]), stored: { removed: '2026-12-06T00:00:00.000Z' }, sessions: new Set(), now: NOW, cap: 3, lastReadAt: null, readError: null })
  assert.equal(removed.startedBy, 'prompt', 'a run after a remove shows its own start')
  assert.equal(removed.startedAt, '2026-12-06T01:00:00.000Z')
})

test('the epic counts come from countEpic; a live lane holds its slot even in review', () => {
  const e = build(runOf([{ agent: 'a', live: true }]), ticket(), ticket({ id: 'acme/app#2', number: 2, open: false }), ticket({ id: 'acme/app#3', number: 3, blockers: ['acme/app#1'] }))
  assert.deepEqual(e.counts, { merged: 1, total: 3, mergeReady: 0, needsYou: 0, stuck: 0, failed: 0, activeLanes: 1, cap: 3 })
  const review = build(runOf([{ agent: 'a', live: true }]), ticket({ prs: [pr({ verdict: { state: 'changes requested', findings: 1 } })] }))
  assert.equal(review.tickets[0].state, 'In review')
  assert.equal(review.counts.activeLanes, 1)
  const waiting = build(null, ticket({ prs: [pr({ verdict: { state: 'reviewing', findings: null } })] }))
  assert.equal(waiting.counts.activeLanes, 0, 'In review with no live lane holds no slot')
})

test('the ticket verdict is the open PR\'s, not an older merged PR\'s', () => {
  const merged = pr({ number: 9, state: 'Merged', verdict: { state: 'approved', findings: null } })
  const open = pr({ number: 11, verdict: { state: 'changes requested', findings: 2 } })
  const t = build(null, ticket({ prs: [open, merged] })).tickets[0]
  assert.deepEqual(t.verdict, { state: 'changes requested', findings: 2 })
  assert.equal(t.state, 'In review')
  const fresh = build(null, ticket({ prs: [pr({ number: 12 }), merged] })).tickets[0]
  assert.equal(fresh.verdict, null, 'a new PR the reviewer has not read yet has no verdict')
})

test('the verdict follows the newest PR that is not Closed, as the lane state does', () => {
  const merged = pr({ number: 9, state: 'Merged', verdict: { state: 'approved', findings: null } })
  const closed = pr({ number: 12, state: 'Closed', verdict: { state: 'changes requested', findings: 3 } })
  assert.deepEqual(build(null, ticket({ prs: [closed, merged] })).tickets[0].verdict, merged.verdict)
  const open = pr({ number: 7, verdict: { state: 'changes requested', findings: 2 } })
  assert.deepEqual(build(null, ticket({ prs: [merged, open] })).tickets[0].verdict, merged.verdict)
})
test('a Closed PR gives no verdict: the open PR\'s counts, a Closed-only ticket has none', () => {
  const closed = pr({ number: 12, state: 'Closed', verdict: { state: 'changes requested', findings: 3 } })
  const open = pr({ number: 7, verdict: { state: 'reviewing', findings: null } })
  assert.deepEqual(build(null, ticket({ prs: [closed, open] })).tickets[0].verdict, open.verdict)
  assert.equal(build(null, ticket({ prs: [closed] })).tickets[0].verdict, null)
})

const jiraTicket = (key: string, title = 'Coupon field') => ticket({ id: key, number: Number(key.split('-')[1]), title, url: `https://example.atlassian.net/browse/${key}`, status: 'In Progress' })
const retitled = (title: string): OrcaRunState => {
  const run = runOf([{ agent: 'sonnet', live: true }])
  run.tasks[0].title = title
  return run
}

test('laneOf: a Jira ticket finds its task by its key as a whole token, never by #n', () => {
  assert.equal(laneOf(retitled('SHOP-41 Coupon field'), { id: 'SHOP-41', number: 41 }).task?.id, 'task_1')
  assert.equal(laneOf(retitled('shop-41: coupon field'), { id: 'SHOP-41', number: 41 }).task?.id, 'task_1')
  assert.equal(laneOf(retitled('SHOP-410 Other'), { id: 'SHOP-41', number: 41 }).task, null)
  assert.equal(laneOf(retitled('#41 Coupon field'), { id: 'SHOP-41', number: 41 }).task, null)
  assert.equal(laneOf(retitled('#1 One'), { id: 'acme/app#1', number: 1 }).task?.id, 'task_1')
})

/** A run whose tasks are listed in this order; `parentId` marks a child task such as a review. */
const tasked = (...tasks: { id: string; title: string; parentId?: string }[]): OrcaRunState => {
  const run = runOf([{ agent: 'sonnet', live: true }])
  run.tasks = tasks.map((t) => ({ ...run.tasks[0], ...t }))
  return run
}

test('laneOf: a top-level task that names the ticket is its lane over a child task that names it', () => {
  const shop = { id: 'SHOP-44', number: 44 }
  const run = tasked({ id: 'task_r', title: 'Review SHOP-44 diff', parentId: 'task_l' }, { id: 'task_l', title: 'SHOP-44 Gift cards' })
  assert.equal(laneOf(run, shop).task?.id, 'task_l')
  const gh = tasked({ id: 'task_r', title: 'Review #1 diff', parentId: 'task_l' }, { id: 'task_l', title: '#1 One' })
  assert.equal(laneOf(gh, { id: 'acme/app#1', number: 1 }).task?.id, 'task_l')
})

test('laneOf: with no top-level task for the ticket, a child task that names it is the lane', () => {
  const nested = tasked({ id: 'task_p', title: 'Run the epic' }, { id: 'task_a', title: 'SHOP-44 Gift cards', parentId: 'task_p' }, { id: 'task_b', title: 'SHOP-45 Tax', parentId: 'task_p' })
  assert.equal(laneOf(nested, { id: 'SHOP-44', number: 44 }).task?.id, 'task_a')
  assert.equal(laneOf(nested, { id: 'SHOP-45', number: 45 }).task?.id, 'task_b')
  assert.equal(laneOf(nested, { id: 'SHOP-46', number: 46 }).task, null)
})

test('laneOf: among top-level tasks, the one whose title starts with the key wins', () => {
  const run = tasked({ id: 'task_f', title: 'Follow up on SHOP-44 copy' }, { id: 'task_l', title: 'SHOP-44: Gift cards' })
  assert.equal(laneOf(run, { id: 'SHOP-44', number: 44 }).task?.id, 'task_l')
  assert.equal(laneOf(tasked({ id: 'task_f', title: 'Follow up on SHOP-44 copy' }), { id: 'SHOP-44', number: 44 }).task?.id, 'task_f')
})

test('a Jira ticket keeps its Jira status; a GitHub ticket has none', () => {
  const run = retitled('SHOP-41 Coupon field')
  const t = buildEpic({ tracker: { ...tracker(jiraTicket('SHOP-41')), id: 'SHOP-40', kind: 'jira' }, run, stored: undefined, sessions: new Set(), now: NOW, cap: 3, lastReadAt: null, readError: null })
  assert.equal(t.source.kind, 'jira')
  assert.equal(t.tickets[0].status, 'In Progress')
  assert.equal(t.tickets[0].state, 'Running')
  assert.equal('status' in build(null).tickets[0], false)
})

test('Canceled: a closed ticket canceled in the tracker, unless a PR of it merged', () => {
  assert.equal(laneState(lane({ ticket: { open: false, canceled: true } })), 'Canceled')
  assert.equal(laneState(lane({ ticket: { open: false, canceled: false } })), 'Merged', 'Jira Done or GitHub completed')
  assert.equal(laneState(lane({ ticket: { open: false, canceled: true, prs: [pr({ state: 'Merged' })] } })), 'Merged')
  assert.equal(laneState(lane({ ticket: { open: false, canceled: true, prs: [pr(), pr({ state: 'Merged', createdAt: '2026-11-30T10:00:00Z' })] } })), 'Merged', 'an older merged PR still wins')
  assert.equal(laneState(lane({ ticket: { open: false, canceled: true, prs: [pr({ state: 'Closed' })] } })), 'Canceled')
})

test('epic end: a canceled ticket is finished and out of the count', () => {
  const merged = ticket({ open: false })
  const canceled = ticket({ id: 'acme/app#2', number: 2, open: false, canceled: true })
  const e = build(null, merged, canceled)
  assert.deepEqual(e.tickets.map((t) => t.state), ['Merged', 'Canceled'])
  assert.deepEqual([e.counts.merged, e.counts.total], [1, 1])
  assert.equal(e.end, 'done')
  const ready = ticket({ id: 'acme/app#3', number: 3, prs: [pr({ verdict: { state: 'approved', findings: 0 } })] })
  assert.equal(build(null, merged, canceled, ready).end, 'merge-ready')
})

test('a silent first terminal does not make a ticket Stuck while a later agent works in its workspace', () => {
  const now = Date.parse('2026-12-06T03:00:00Z')
  const run = {
    run: { id: 'r', objective: '', coordinator: 'c', createdAt: '2026-12-06T01:00:00Z' },
    tasks: [{ id: 't', title: '#12 x', spec: '', status: 'completed', result: null, dispatchId: 'd', parentId: null }],
    workers: [{ dispatchId: 'd', taskId: 't', live: false, attention: [], terminal: 'old' }],
    dispatches: { d: { profile: null, dispatchedAt: '2026-12-06T01:00:00Z', paneKey: null, failure: null } },
    terminals: { old: now - 45 * 60_000 }, asks: [], agents: {}
  } as unknown as OrcaRunState
  const ticket = { id: 'acme/app#12', number: 12, title: 'x', url: '', open: true, canceled: false, prs: [], blockers: [] } as unknown as TrackerTicket
  const agent = { state: 'Working' as const, agent: 'claude', title: 'fixes', step: null, message: null, since: null, terminal: 'new', paneKey: null }
  const epic = buildEpic({ tracker: { id: 'acme/app#9', title: 'E', url: '', kind: 'github', tickets: [ticket] } as TrackerEpic, run, stored: undefined, sessions: new Set(), now, cap: 3, lastReadAt: null, readError: null, work: new Map([[ticket.id, { agent, lastOutputAt: now - 1000 }]]) })
  assert.equal(epic.tickets[0].state, 'Running')
})

test('a lane is Stuck by its own silence, whatever else prints in its workspace', () => {
  const run = runOf([{ live: true, agent: 'claude', lastOut: NOW - 45 * 60_000 }])
  const agent = { state: 'Working' as const, agent: 'claude', title: 'x', step: null, message: null, since: null, terminal: run.workers[0].terminal, paneKey: null }
  const t = buildEpic({ tracker: tracker(ticket()), run, stored: undefined, sessions: new Set(), now: NOW, cap: 3, lastReadAt: null, readError: null, work: new Map([[ticket().id, { agent, lastOutputAt: NOW }]]) }).tickets[0]
  assert.equal(t.state, 'Stuck')
})

test("a subtask's state: the task manager's end, then the run's task, then a sign that work began", () => {
  const open = { open: true }
  assert.equal(subtaskState({ open: false }, null, true), 'Done')
  assert.equal(subtaskState({ open: false, canceled: true }, { status: 'completed' }, false), 'Canceled')
  assert.equal(subtaskState(open, { status: 'completed' }, true), 'Done')
  assert.equal(subtaskState(open, { status: 'failed' }, false), 'Failed')
  assert.equal(subtaskState(open, { status: 'pending' }, true), 'Doing')
  assert.equal(subtaskState({ open: true, doing: true }, null, false), 'Doing')
  assert.equal(subtaskState(open, null, false), 'To do')
})
