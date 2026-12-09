import { assert, test } from 'orca/testing'
import type { Run, RunLane } from '../model/types'
import { STUCK_MS } from './build'
import type { TrackerIssue, TrackerPr } from './github'
import type { OrcaRunState, OrcaTask } from './orca'
import { buildRun, diffRuns, runOfObjective, runPromptFor, runState, shortName, STEPS_LINE, withStepStarts, type RunStateInput } from './runs'

const NOW = Date.parse('2026-12-07T02:00:00Z')
const parse = (s: string) => (/^https:\/\/github\.com\/acme\/app\/issues\/(\d+)$/.exec(s) ? { id: `acme/app#${s.split('/').at(-1)}` } : null)

test('the objective prefix names the run before any epic parse', () => {
  assert.deepEqual(runOfObjective('Issue: https://github.com/acme/app/issues/7 Coupon rounds down', 'run_1', parse), { kind: 'issue', id: 'acme/app#7', title: 'Coupon rounds down' })
  assert.deepEqual(runOfObjective('Task: Update the README for https://github.com/acme/app/issues/7', 'run_2', parse), {
    kind: 'task',
    id: 'task:run_2',
    title: 'Update the README for https://github.com/acme/app/issues/7'
  })
  assert.deepEqual(runOfObjective('Issue: nonsense', 'run_3', parse), { kind: 'issue', id: null, title: '' })
  assert.equal(runOfObjective('https://github.com/acme/app/issues/9 Epic', 'run_4', parse), null)
})

const pr = (over: Partial<TrackerPr> = {}): TrackerPr => ({
  number: 76, url: 'https://github.com/acme/app/pull/76', state: 'Open', checks: { done: 2, total: 2, failing: 0, running: false },
  review: null, createdAt: '2026-12-07T01:00:00Z', branch: 'b', verdict: null, ...over
})
const st = (over: Partial<RunStateInput> = {}): RunStateInput => ({
  open: true, prs: [], steps: [{ state: 'Doing' }], kind: 'issue', hasRun: true, live: true, needsYou: false, idleMs: 60_000, ...over
})

test('run state follows §13: Needs you, Failed, Merged/Done, Stuck, Stopped, the PR, Running', () => {
  assert.equal(runState(st({ needsYou: true, prs: [pr({ state: 'Merged' })] })), 'Needs you')
  assert.equal(runState(st({ live: false, steps: [{ state: 'Failed' }] })), 'Failed')
  assert.equal(runState(st({ live: true, steps: [{ state: 'Failed' }] })), 'Running', 'a live session may still recover the step')
  assert.equal(runState(st({ idleMs: STUCK_MS + 1, prs: [pr()] })), 'Stuck')
  assert.equal(runState(st({ idleMs: STUCK_MS })), 'Running')
  assert.equal(runState(st({ live: false, prs: [pr({ state: 'Merged' })] })), 'Merged', 'a merged PR wins over steps left with the session gone')
  assert.equal(runState(st({ live: false, open: false })), 'Done', 'a closed issue wins over Stopped')
  assert.equal(runState(st({ idleMs: STUCK_MS + 1, prs: [pr({ state: 'Merged' })] })), 'Merged', 'a merged PR wins over Stuck')
  assert.equal(runState(st({ live: false, steps: [{ state: 'Done' }], prs: [pr({ state: 'Merged' })] })), 'Merged')
  assert.equal(runState(st({ prs: [pr({ state: 'Merged' })] })), 'Merged', 'a live session with a merged PR')
  assert.equal(runState(st({ open: false })), 'Done', 'an issue closed with no merged PR')
  assert.equal(runState(st({ live: false })), 'Stopped')
  assert.equal(runState(st({ live: false, steps: [] })), 'Stopped', 'no steps reported and the session gone')
  assert.equal(runState(st({ kind: 'task', live: false, steps: [{ state: 'Done' }] })), 'Done')
  assert.equal(runState(st({ kind: 'issue', live: false, steps: [{ state: 'Done' }] })), 'Stopped', 'an issue with no PR is not done')
  assert.equal(runState(st({ live: false, steps: [{ state: 'Done' }], prs: [pr({ verdict: { state: 'approved', findings: 0 } })] })), 'Merge-ready')
  assert.equal(runState(st({ prs: [pr({ verdict: { state: 'reviewing', findings: null } })] })), 'In review')
  assert.equal(runState(st({ prs: [pr({ state: 'Draft' })] })), 'PR open', 'the §10 sample: a draft while a step is Doing')
  assert.equal(runState(st({ prs: [pr({ state: 'Closed' })] })), 'Running')
  assert.equal(runState(st({ hasRun: false, live: false, steps: [] })), 'Running', 'started, the session has not made its run yet')
})

const task = (id: string, status: string, over: Partial<OrcaTask> = {}): OrcaTask => ({
  id, title: id.replace('t_', 'Step '), spec: '', status, result: null, dispatchId: null, deps: [], createdAt: `2026-12-07T01:0${id.at(-1)}:00.000Z`, ...over
})
const orcaRun = (over: Partial<OrcaRunState> = {}): OrcaRunState => ({
  run: { id: 'run_1', objective: 'Issue: https://github.com/acme/app/issues/71 Coupon', coordinator: 'term_s', createdAt: '2026-12-07T01:00:00.000Z' },
  tasks: [task('t_3', 'pending', { deps: ['t_2'] }), task('t_1', 'completed'), task('t_2', 'dispatched')],
  workers: [],
  dispatches: {},
  asks: [],
  terminals: { term_s: NOW - 60_000 },
  kind: 'issue',
  panes: { term_s: { paneKey: 'tab:leaf', worktreeId: null, path: '/home/me/storefront', branch: 'wedgey/71-coupon', agent: 'claude' } },
  agents: { 'tab:leaf': { state: 'working', message: null, updatedAt: NOW - 120_000 } },
  ...over
})
const issue = (over: Partial<TrackerIssue> = {}): TrackerIssue => ({ id: 'acme/app#71', number: 71, title: 'Coupon total rounds down', url: 'https://github.com/acme/app/issues/71', open: true, epic: false, prs: [pr({ state: 'Draft' })], ...over })
const build = (over: Partial<Parameters<typeof buildRun>[0]> = {}) =>
  buildRun({ id: 'acme/app#71', kind: 'issue', title: 'Coupon', issue: issue(), run: orcaRun(), stored: undefined, sessions: new Set(), now: NOW, lastReadAt: null, readError: null, ...over })

test('an issue run: steps in creation order with their §13 states, the waits, the PR, the workspace and the session', () => {
  const r = build({ stored: { startedAt: '2026-12-07T00:59:00.000Z', startedBy: 'start' } })
  assert.deepEqual(r.steps.map((s) => [s.title, s.state, s.waitsFor]), [['Step 1', 'Done', []], ['Step 2', 'Doing', []], ['Step 3', 'To do', ['Step 2']]])
  assert.equal(r.state, 'PR open')
  assert.equal(r.title, 'Coupon total rounds down')
  assert.equal(r.number, 71)
  assert.deepEqual(r.prs.map((p) => [p.number, p.state]), [[76, 'Draft']])
  assert.equal(r.workspace, 'storefront · wedgey/71-coupon')
  assert.deepEqual(r.profile, { agent: 'claude', model: null, effort: null })
  assert.equal(r.hasSession, true)
  assert.equal(r.startedBy, 'start')
  assert.equal(r.startedAt, '2026-12-07T00:59:00.000Z')
  assert.equal(r.lastActivityAt, new Date(NOW - 60_000).toISOString())
  assert.deepEqual(r.lanes, [])
  assert.equal(r.question, null)
})

test('step states map every Orca task status; a failed step carries its result', () => {
  const tasks = ['pending', 'ready', 'dispatched', 'completed', 'blocked', 'failed', 'odd'].map((s, i) => task(`t_${i}`, s, { result: s === 'failed' ? 'Spec times out after 120 s.' : null }))
  const r = build({ run: orcaRun({ tasks, terminals: {} }), issue: issue({ prs: [] }) })
  assert.deepEqual(r.steps.map((s) => s.state), ['To do', 'To do', 'Doing', 'Done', 'Blocked', 'Failed', 'To do'])
  assert.equal(r.state, 'Failed')
  assert.equal(r.error, 'Step 5 failed: Spec times out after 120 s.')
  assert.equal(r.hasSession, false)
  assert.equal(build({ run: orcaRun({ tasks: [task('t_1', 'failed')], terminals: {} }) }).steps[0].error, 'Failed')
})

test('Needs you: the session waits on its pane, with its last message as the question; a reply goes through the session', () => {
  const r = build({ run: orcaRun({ agents: { 'tab:leaf': { state: 'waiting', message: 'Keep the 0.3.4 section, or replace it?', updatedAt: NOW - 120_000 } } }) })
  assert.equal(r.state, 'Needs you')
  assert.deepEqual(r.question, { text: 'Keep the 0.3.4 section, or replace it?', askedAt: new Date(NOW - 120_000).toISOString(), replySupported: false })
  const blocked = build({ run: orcaRun({ agents: { 'tab:leaf': { state: 'blocked', message: null, updatedAt: null } } }) })
  assert.deepEqual(blocked.question, { text: 'The session is waiting for you.', askedAt: '2026-12-07T01:00:00.000Z', replySupported: false })
  assert.equal(build({ run: orcaRun({ terminals: {}, agents: { 'tab:leaf': { state: 'waiting', message: 'x', updatedAt: 1 } } }) }).question, null, 'a closed session asks nothing')
})

test('a split run: tasks with a worker are lanes, with their question and the lane state', () => {
  const run = orcaRun({
    tasks: [task('t_1', 'dispatched', { title: '#71 · API change', dispatchId: 'ctx_a' }), task('t_2', 'completed', { title: '#71 · UI change', dispatchId: 'ctx_b' }), task('t_3', 'pending')],
    workers: [
      { dispatchId: 'ctx_a', taskId: 't_1', live: true, attention: ['input'], terminal: 'term_a' },
      { dispatchId: 'ctx_b', taskId: 't_2', live: false, attention: [], terminal: null }
    ],
    dispatches: {
      ctx_a: { profile: { agent: 'claude', model: 'sonnet', effort: 'medium' }, dispatchedAt: '2026-12-07T01:01:00.000Z', paneKey: 'pa', failure: null },
      ctx_b: { profile: null, dispatchedAt: '2026-12-07T01:02:00.000Z', paneKey: 'pb', failure: null }
    },
    asks: [{ kind: 'question', id: 'msg_1', dispatchId: 'ctx_a', text: 'Which API?', at: '2026-12-07T01:30:00.000Z' }],
    terminals: { term_s: NOW, term_a: NOW - 1000 }
  })
  assert.equal(build({ run, sessions: new Set(['pb']) }).lanes[0].state, 'Running', 'the live session answers its lane')
  run.run.coordinator = 'term_gone'
  const r = build({ run, sessions: new Set(['pb']) })
  assert.deepEqual(r.lanes.map((l) => [l.title, l.state, l.holdsLane, l.hasSession]), [['#71 · API change', 'Needs you', true, true], ['#71 · UI change', 'Merge-ready', false, true]])
  assert.deepEqual(r.lanes[0].profile, { agent: 'claude', model: 'sonnet', effort: 'medium' })
  assert.equal(r.lanes[0].lastActivityAt, new Date(NOW - 1000).toISOString())
  assert.equal(r.lanes[1].lastActivityAt, null)
  assert.deepEqual(r.question, { text: 'Which API?', askedAt: '2026-12-07T01:30:00.000Z', replySupported: true })
  assert.equal(r.state, 'Needs you')
})

test('a split lane whose first try Orca recovery abandoned keeps its retry', () => {
  const run = orcaRun({
    tasks: [task('t_1', 'failed', { title: '#71 · API change', dispatchId: 'ctx_b', result: 'tests failed' })],
    workers: [
      { dispatchId: 'ctx_a', taskId: 't_1', live: false, attention: ['failure', 'interruption', 'unverifiable'], terminal: 'term_a' },
      { dispatchId: 'ctx_b', taskId: 't_1', live: false, attention: ['failure'], terminal: 'term_b' }
    ],
    dispatches: {
      ctx_a: { profile: null, dispatchedAt: '2026-12-07T01:01:00.000Z', paneKey: 'pa', failure: 'The assigned worker terminal is no longer live after orchestration recovery.' },
      ctx_b: { profile: null, dispatchedAt: '2026-12-07T01:02:00.000Z', paneKey: 'pb', failure: 'stopped' }
    }
  })
  assert.equal(build({ run }).lanes[0].state, 'Queued', 'the lost try does not use up the retry')
})

test('before the session makes its run: the issue from GitHub decides, else Running', () => {
  const r = build({ run: null, stored: { startedAt: '2026-12-07T01:59:00.000Z', startedBy: 'start' } })
  assert.equal(r.state, 'PR open')
  const bare = build({ run: null, issue: null, title: '' })
  assert.deepEqual([bare.state, bare.title, bare.number, bare.url, bare.startedBy, bare.workspace, bare.profile], ['Running', 'acme/app#71', 71, null, null, null, null])
  const t = build({ id: 'task:run_1', kind: 'task', title: 'Update the README for release 0.3.5', issue: null, run: orcaRun({ panes: {} }) })
  assert.deepEqual([t.number, t.title, t.startedBy, t.workspace, t.profile], [null, 'Update the README for release 0.3.5', 'prompt', null, null])
})

test('short names: the issue number, or a task cut to 3 words', () => {
  assert.equal(shortName({ kind: 'issue', number: 1171, title: 'x' }), '#1171')
  assert.equal(shortName({ kind: 'task', number: null, title: 'Update the README for release 0.3.5' }), 'Update the README…')
  assert.equal(shortName({ kind: 'task', number: null, title: ' README task ' }), 'README task')
})

const run = (over: Partial<Run> = {}): Run => ({ ...build(), ...over })
const at = (m: number) => new Date(NOW + m * 60_000).toISOString()

test('activity: a first sight logs nothing; later reads log steps, a split, and the attention states', () => {
  const first = diffRuns({}, [run()], at(0))
  assert.deepEqual(first.events, [])
  assert.equal(first.next['acme/app#71'].steps.t_2.since, null)
  const r2 = run({
    steps: [{ ...run().steps[0] }, { ...run().steps[1], state: 'Done' }, { ...run().steps[2], state: 'Doing' }]
  })
  const second = diffRuns(first.next, [r2], at(1))
  assert.deepEqual(second.events.map((e) => [e.type, e.step]).reverse(), [['Step done', 'Step 2'], ['Step started', 'Step 3']])
  assert.equal(second.next['acme/app#71'].steps.t_3.since, at(1))
  assert.equal(second.next['acme/app#71'].steps.t_1.since, null, 'unchanged keeps its time')
  assert.equal(withStepStarts(r2, second.next['acme/app#71']).steps[2].startedAt, at(1))
  assert.equal(withStepStarts(r2, undefined).steps[2].startedAt, null)
  assert.equal(withStepStarts(r2, second.next['acme/app#71']).steps[1].startedAt, null)
  const lane: RunLane = { id: 'l', title: 'API', state: 'Running', profile: null, prs: [], lastActivityAt: null, hasSession: true, holdsLane: true, question: null }
  const split = diffRuns(second.next, [{ ...r2, lanes: [lane, { ...lane, id: 'm' }] }], at(2))
  assert.deepEqual(split.events.map((e) => [e.type, e.lanes]), [['Split into lanes', 2]])
  for (const state of ['Needs you', 'Failed', 'Stopped'] as const) assert.deepEqual(diffRuns(first.next, [run({ state })], at(3)).events.map((e) => e.type), [state])
  const merged = run({ state: 'Merged', prs: [{ ...run().prs[0], state: 'Merged' }] })
  assert.deepEqual(diffRuns(first.next, [merged], at(4)).events, [{ type: 'Done', runId: 'acme/app#71', at: at(4), pr: { number: 76, url: 'https://github.com/acme/app/pull/76' } }])
  assert.deepEqual(diffRuns(first.next, [run({ state: 'Done', prs: [] })], at(4)).events, [{ type: 'Done', runId: 'acme/app#71', at: at(4) }])
  assert.deepEqual(diffRuns(first.next, [], at(5)).next, first.next, 'a run missing from a read keeps its snapshot')
})

test('the prompt: the work, the run to create with its prefix, the steps line, the PR link for an issue, the notes', () => {
  const issueP = runPromptFor({ kind: 'issue', url: 'https://github.com/acme/app/issues/71', number: 71, title: 'Say "hi"' }, ' Mind the API. ')
  assert.equal(
    issueP,
    [
      'Work on issue https://github.com/acme/app/issues/71: Say "hi". Open one PR for it.',
      'First create this session\'s Orca run: `orca orchestration run-create --objective "Issue: https://github.com/acme/app/issues/71 Say \\"hi\\"" --json`.',
      STEPS_LINE,
      'Link the PR with `orca worktree set --worktree current --issue 71 --pr <pr> --json`.',
      'Notes:\nMind the API.'
    ].join('\n\n')
  )
  const taskP = runPromptFor({ kind: 'task', text: 'Update the\nREADME $HOME' })
  assert.ok(taskP.startsWith('Task: Update the\nREADME $HOME\n\n'))
  assert.ok(taskP.includes('--objective "Task: Update the README \\$HOME"'))
  assert.ok(!taskP.includes('worktree set') && !taskP.includes('Notes') && !taskP.includes('Load skill'))
})

test('an issue closed as not planned is Canceled, not Done; a merged PR still wins; completed stays Done', () => {
  assert.equal(runState(st({ live: false, open: false, canceled: true })), 'Canceled')
  assert.equal(runState(st({ live: false, open: false, canceled: true, prs: [pr({ state: 'Merged' })] })), 'Merged')
  assert.equal(runState(st({ live: false, open: false, canceled: false })), 'Done')
  assert.equal(runState(st({ live: false, open: false })), 'Done')
})

test('a run that turns Canceled logs Canceled once', () => {
  const first = diffRuns({}, [run()], at(0))
  const second = diffRuns(first.next, [run({ state: 'Canceled' })], at(1))
  assert.deepEqual(second.events.map((e) => e.type), ['Canceled'])
  assert.deepEqual(diffRuns(second.next, [run({ state: 'Canceled' })], at(2)).events, [])
})

test('buildRun: a not-planned issue with no merged PR is a Canceled run', () => {
  const closed = (canceled: boolean) => build({ issue: issue({ open: false, canceled, prs: [] }) }).state
  assert.equal(closed(true), 'Canceled')
  assert.equal(closed(false), 'Done')
})
