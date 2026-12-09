import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { isRunEvent, type Model, type Run, type RunActivityEvent } from '../model/types'
import { start } from './app'
import { CliError } from './cli'
import { fakeCli, fixture, focusOn, SPIKE, SPIKE_PATH, issueAnswer, terminalsWithout } from './fixtures'
import { ISSUE_QUERY } from './github'
import { runPromptFor } from './runs'

const EPIC_URL = 'https://github.com/acme/app/issues/99'
const EPIC = 'acme/app#99'
const ISSUE = 'acme/app#3'
const ISSUE_URL = 'https://github.com/acme/app/issues/3'
const TASK = 'task:run_task'
const COORDINATOR = 'term_3ffa7f47-a901-41d4-b024-931b3e2b03af'
const COORDINATOR_PANE = '53ee323e-e752-4572-b684-933c87076ba2:fc0a8f81-0a73-42ea-a00f-0591ade81aa0'
const LANE = 'term_dde4f306-6374-44b0-b9cb-364188d9ae9d'
const NOW = 1796521135408 + 60_000
const ISSUE_READ = `gh api graphql -f query=${ISSUE_QUERY}`
const OPEN_ISSUES = 'gh api graphql -f query=query($owner: String!, $repo: String!) {'

const task = (id: string, title: string, status: string, at: string, over: Record<string, unknown> = {}) => ({
  id, task_title: title, spec: '', status, deps: '[]', result: null, created_at: `2026-12-06 01:4${at}`, dispatch_id: null, ...over
})
const ok = (result: unknown) => ({ ok: true, result })

type Opts = { issueRun?: boolean; taskRun?: boolean; split?: boolean; agents?: unknown[] }

/** The recorded epic run, plus an issue run (#3, its session open in the coordinator's terminal) and a task run whose session is gone. */
function answers({ issueRun = true, taskRun = true, split = false, agents = [] }: Opts = {}) {
  const runList = fixture('orca-run-list-full.json')
  runList.result.runs[0].objective = `${EPIC_URL} Handwritten epic`
  if (issueRun) runList.result.runs.push({ id: 'run_issue', objective: `Issue: ${ISSUE_URL} Third`, coordinator_handle: COORDINATOR, created_at: '2026-12-06T01:30:00Z' })
  if (taskRun) runList.result.runs.push({ id: 'run_task', objective: `Task: Update the README for ${EPIC_URL}`, coordinator_handle: 'term_gone', created_at: '2026-12-06T01:31:00Z' })
  const epicTasks = fixture('orca-task-list-full.json')
  epicTasks.result.tasks[0].task_title = '#1 First ticket'
  const steps = {
    tasks: [
      task('task_s1', 'Reproduce the bug', 'completed', '0:10'),
      task('task_s2', 'Fix the rounding', 'dispatched', '0:20'),
      task('task_s3', 'Open the PR', 'pending', '0:30', { deps: '["task_s2"]' }),
      ...(split ? [task('task_ab83ece1aa90', 'API change', 'dispatched', '0:40', { dispatch_id: 'ctx_580a51d77160' })] : [])
    ]
  }
  const runOf = (args: string[]) => args[args.indexOf('--run') + 1]
  const byRun = (epic: unknown, issue: unknown, other: unknown) => (args: string[]) => (runOf(args) === 'run_a270521eb439' ? epic : runOf(args) === 'run_issue' ? issue : other)
  return {
    state: steps,
    answers: {
      [ISSUE_READ]: issueAnswer(3),
      'orca orchestration run-list': runList,
      'orca terminal list': fixture('orca-terminal-list.json'),
      'orca orchestration task-list': byRun(epicTasks, ok(steps), ok({ tasks: [task('task_t1', 'Read the README', 'completed', '1:10')] })),
      'orca orchestration worker-list': byRun(fixture('orca-worker-list-asking.json'), split ? fixture('orca-worker-list-asking.json') : ok({ workers: [] }), ok({ workers: [] })),
      'orca orchestration inbox': byRun(fixture('orca-inbox.json'), split ? fixture('orca-inbox.json') : ok({ messages: [] }), ok({ messages: [] })),
      'orca orchestration worker-show': fixture('orca-worker-show-full.json'),
      'orca orchestration reply': fixture('orca-reply.json'),
      'orca terminal switch': (args: string[]) => (args.includes('term_gone') ? { ok: false, error: { message: 'No such terminal.' } } : ok({})),
      'orca agent list': ok({ agents }),
      [OPEN_ISSUES]: { data: { repository: { issues: { nodes: [
        { number: 99, title: 'Handwritten epic', url: EPIC_URL, subIssuesSummary: { total: 4 } },
        { number: 5, title: 'A plain issue', url: 'https://github.com/acme/app/issues/5', subIssuesSummary: { total: 0 } }
      ] } } } },
      'gh repo view': { nameWithOwner: 'acme/app' },
      'gh api graphql': fixture('gh-epic-handwritten.json')
    } as Record<string, unknown>
  }
}

const workspace = {
  'workspace.readContext': { workspaceId: 'wt_1', branch: 'main', displayName: 'app', terminals: [] },
  'workspace.list': { workspaces: [{ id: 'wt_1', kind: 'worktree', name: 'app', path: '/repo/app', branch: 'main', hostId: 'local' }], truncated: false },
  'agent.launch': { terminalId: 'term_new' }
}

async function mount(a: Record<string, unknown>, host: Parameters<typeof mockHost>[0] = {}) {
  const cli = fakeCli(a)
  let app: { stop(): void } | undefined
  const module = {
    default: (orca: Parameters<typeof start>[0]) => {
      app = start(orca, { cli, now: () => NOW, isHere: (path) => path.startsWith('/repo/') || path === SPIKE_PATH })
    },
    deactivate: () => app?.stop()
  }
  const w = await mountWorker(module as never, { host: mockHost({ ...host, results: { ...focusOn(SPIKE, SPIKE_PATH), ...host.results } }), events: ['agent.status.changed', 'workspace.changed'] })
  const get = async () => (await w.request('epics.refresh', {})) as Model
  return { w, cli, get, model: (await w.request('epics.get', {})) as Model }
}
const runOf = (m: Model, id: string) => m.runs.find((r) => r.id === id)!
const done = async (w: Awaited<ReturnType<typeof mount>>['w']) => {
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
}

test('issue and task runs come from their objective prefix, before the epic parse', async () => {
  // The task's session is gone, so only a start from this workspace ties it here.
  const { w, model } = await mount(answers().answers, { storage: { runs: { [TASK]: { workspace: SPIKE } } } })
  assert.deepEqual(model.runs.map((r) => [r.id, r.kind]), [[TASK, 'task'], [ISSUE, 'issue']])
  assert.deepEqual(model.epics.map((e) => [e.id, e.hasOrchestrator]), [[EPIC, true]], 'the task naming the epic link is not the epic')
  const issue = runOf(model, ISSUE)
  assert.deepEqual(issue.steps.map((s) => [s.title, s.state, s.waitsFor]), [['Reproduce the bug', 'Done', []], ['Fix the rounding', 'Doing', []], ['Open the PR', 'To do', ['Fix the rounding']]])
  assert.deepEqual([issue.number, issue.url, issue.hasSession, issue.startedBy], [3, ISSUE_URL, true, 'prompt'])
  assert.deepEqual(issue.prs.map((p) => p.state), ['Draft', 'Closed'])
  assert.equal(issue.workspace, 'repo · main')
  assert.equal(issue.state, 'PR open')
  const t = runOf(model, TASK)
  assert.deepEqual([t.title, t.state, t.hasSession, t.url, t.prs], [`Update the README for ${EPIC_URL}`, 'Done', false, null, []])
  assert.deepEqual(model.lanes, { inUse: 1, cap: 3 })
  const bar = w.host.callsOf('statusBar.update').at(-1) as { text: string; tooltip: string }
  assert.equal(bar.text, '3 runs', "the epic's question is its live orchestrator's")
  assert.equal(bar.tooltip, 'Epic #99: 0 of 4 merged\nIssue #3: PR open, 1/3 steps\nUpdate the README…: done')
  await done(w)
})

test('a waiting session is Needs you with its last message; a reply goes through the session; the toast names the run', async () => {
  const agents = [{ paneKey: COORDINATOR_PANE, state: 'waiting', lastAssistantMessage: 'Keep the 0.3.4 section?', updatedAt: NOW - 1000 }]
  const { w, model } = await mount(answers({ agents }).answers)
  const issue = runOf(model, ISSUE)
  assert.equal(issue.state, 'Needs you')
  assert.deepEqual(issue.question, { text: 'Keep the 0.3.4 section?', askedAt: new Date(NOW - 1000).toISOString(), replySupported: false })
  assert.deepEqual(await w.request('reply.send', { runId: ISSUE, text: 'Keep it.' }), { sent: false, reason: 'This run has no question to answer here. Open its session to reply.' })
  assert.deepEqual(await w.request('reply.send', { runId: 'acme/app#404', text: 'x' }), { sent: false, reason: 'This run has no question to answer here. Open its session to reply.' })
  const shown = w.host.callsOf('notifications.show').map((c: any) => c.title)
  assert.ok(shown.includes('#3 needs you'))
  assert.ok(shown.includes('Update the README… is done'))
  await done(w)
})

test('a failed agent list is logged and the runs still read', async () => {
  const { w, model } = await mount({ ...answers().answers, 'orca agent list': () => { throw new Error('agent list broke') } })
  assert.ok(w.logs.some((l) => l.includes('agent list broke')))
  assert.equal(runOf(model, ISSUE).state, 'PR open')
  await done(w)
})

test('a later read logs the run steps that moved, and stamps when a step started', async () => {
  const a = answers()
  const { w, get } = await mount(a.answers)
  a.state.tasks[1].status = 'completed'
  a.state.tasks[2].status = 'dispatched'
  const model = await get()
  const events = model.activity.filter(isRunEvent) as RunActivityEvent[]
  assert.deepEqual(events.map((e) => [e.type, e.step, e.runId]), [['Step started', 'Open the PR', ISSUE], ['Step done', 'Fix the rounding', ISSUE]], 'newest first')
  assert.equal(runOf(model, ISSUE).steps[2].startedAt, new Date(NOW).toISOString())
  assert.ok(model.activity.some((e) => !isRunEvent(e) && e.type === 'Epic started'), 'epic lines stay beside them')
  const stored = w.host.data().storage as { runSnapshot: Record<string, unknown> }
  assert.ok(stored.runSnapshot[ISSUE])
  await done(w)
})

test('a split run: its lanes count against the one cap with the epic, answer in the panel and open their session', async () => {
  // The session is gone, so its lane's question is the owner's.
  const { w, cli, model } = await mount({ ...answers({ split: true }).answers, 'orca terminal list': terminalsWithout(COORDINATOR) })
  const issue = runOf(model, ISSUE)
  assert.deepEqual(issue.lanes.map((l) => [l.title, l.state, l.holdsLane]), [['API change', 'Needs you', true]])
  assert.equal(issue.state, 'Needs you')
  assert.equal(issue.question?.replySupported, true)
  assert.deepEqual(model.lanes, { inUse: 2, cap: 3 })
  assert.deepEqual(await w.request('reply.send', { runId: ISSUE, text: 'Use v2.' }), { sent: true })
  const reply = cli.calls.find((c) => c[2] === 'reply')!
  assert.deepEqual(reply.slice(3, 9), ['--id', 'msg_9f6afae3772d', '--body', 'Use v2.', '--from', COORDINATOR])
  assert.deepEqual(await w.request('reply.send', { runId: ISSUE, laneId: 'task_ab83ece1aa90', text: 'Again.' }), { sent: true })
  assert.deepEqual(await w.request('session.open', { kind: 'lane', runId: ISSUE, laneId: 'task_ab83ece1aa90' }), { opened: true })
  assert.deepEqual(cli.calls.filter((c) => c[2] === 'switch').at(-1)!.slice(3, 5), ['--terminal', LANE])
  assert.deepEqual(await w.request('session.open', { kind: 'lane', runId: ISSUE, laneId: 'nope' }), { opened: false, reason: 'This lane has no session.' })
  await done(w)
})

test('session.open shows the run session while its terminal is open', async () => {
  const { w, cli } = await mount(answers().answers)
  assert.deepEqual(await w.request('session.open', { kind: 'run', runId: ISSUE_URL }), { opened: true })
  assert.deepEqual(cli.calls.filter((c) => c[2] === 'switch').at(-1)!.slice(3, 5), ['--terminal', COORDINATOR])
  assert.deepEqual(await w.request('session.open', { kind: 'run', runId: TASK }), { opened: false, reason: 'No such terminal.' })
  assert.deepEqual(await w.request('session.open', { kind: 'run', runId: 'task:nope' }), { opened: false, reason: 'This run has no session.' })
  await done(w)
})

test('issues.open lists the open issues that are not epics, and which have a live session', async () => {
  const { w } = await mount(answers().answers, { results: workspace })
  assert.deepEqual(await w.request('issues.open', {}), { issues: [{ id: 'acme/app#5', title: 'A plain issue' }], running: [ISSUE], repo: 'acme/app' })
  await done(w)
  const none = await mount(answers().answers, { results: { 'workspace.readContext': null } })
  assert.deepEqual(await none.w.request('issues.open', {}), { error: 'no_workspace', reason: 'No workspace is focused.' })
  await done(none.w)
})

test('run.start for an issue launches the session with the run prompt, no orchestrator skill, and records the start', async () => {
  const { w } = await mount(answers({ issueRun: false }).answers, { results: workspace, settings: { orchestratorSkill: 'run-epic' } })
  assert.deepEqual(await w.request('run.start', { kind: 'issue', issueId: ISSUE_URL, notes: 'Mind the API.' }), { started: true })
  const prompt = (w.host.calls.find((c) => c.method === 'agent.launch')?.params as { prompt: string }).prompt
  assert.equal(prompt, runPromptFor({ kind: 'issue', url: ISSUE_URL, number: 3, title: issueAnswer(3).data.repository.issue.title }, 'Mind the API.'))
  assert.ok(!prompt.includes('Load skill'))
  assert.equal((w.host.data().storage as { runs: Record<string, { startedBy: string }> }).runs[ISSUE].startedBy, 'start')
  const model = (await w.request('epics.get', {})) as Model
  assert.deepEqual([runOf(model, ISSUE).startedBy, runOf(model, ISSUE).steps], ['start', []])
  assert.deepEqual(await w.request('run.start', { kind: 'issue', issueId: ISSUE }), { error: 'already_running', reason: `${ISSUE} was started a moment ago.` })
  assert.equal(w.host.callsOf('agent.launch').length, 1)
  await done(w)
})

test('run.start answers each refusal', async () => {
  const live = await mount(answers().answers, { results: workspace })
  assert.deepEqual(await live.w.request('run.start', { kind: 'issue', issueId: ISSUE }), { error: 'already_running', reason: `${ISSUE} already has a session.` })
  assert.deepEqual(await live.w.request('run.start', { kind: 'issue', issueId: '#3' }), { error: 'invalid_issue', reason: 'Not an issue link or id: #3' })
  assert.deepEqual(await live.w.request('run.start', { kind: 'task', text: '  ' }), { error: 'invalid_task', reason: 'Describe the task.' })
  await done(live.w)
  const closed = await mount({ ...answers({ issueRun: false }).answers, [ISSUE_READ]: issueAnswer(3, { state: 'CLOSED' }) }, { results: workspace })
  assert.deepEqual(await closed.w.request('run.start', { kind: 'issue', issueId: ISSUE }), { error: 'invalid_issue', reason: `${ISSUE} is closed.` })
  await done(closed.w)
  const epic = await mount({ ...answers({ issueRun: false }).answers, [ISSUE_READ]: issueAnswer(3, { subIssuesSummary: { total: 2 } }) }, { results: workspace })
  assert.deepEqual(await epic.w.request('run.start', { kind: 'issue', issueId: ISSUE }), { error: 'invalid_issue', reason: 'This issue is an epic. Use the Epic tab.' })
  assert.equal(epic.w.host.callsOf('agent.launch').length, 0)
  await done(epic.w)
  const limited = await mount({ ...answers({ issueRun: false }).answers, [ISSUE_READ]: () => { throw new CliError('rate_limited', 'slow down') } }, { results: workspace })
  assert.deepEqual(await limited.w.request('run.start', { kind: 'issue', issueId: ISSUE }), { error: 'rate_limited', reason: 'slow down' })
  await done(limited.w)
  const other = await mount({ ...answers({ issueRun: false }).answers, 'gh repo view': { nameWithOwner: 'acme/web' } }, { results: workspace })
  assert.deepEqual(await other.w.request('run.start', { kind: 'issue', issueId: ISSUE }), { error: 'no_workspace', reason: 'The focused workspace is acme/web. Open a workspace of acme/app first.' })
  await done(other.w)
  const failing = await mount(answers({ issueRun: false }).answers, { results: { ...workspace, 'agent.launch': () => { throw new Error('Agent claude is not installed') } } })
  assert.deepEqual(await failing.w.request('run.start', { kind: 'issue', issueId: ISSUE }), { error: 'launch_failed', reason: 'Agent claude is not installed' })
  assert.deepEqual(await failing.w.request('run.start', { kind: 'task', text: 'Do it' }), { error: 'launch_failed', reason: 'Agent claude is not installed' })
  await done(failing.w)
  const nowhere = await mount(answers().answers, { results: { 'workspace.readContext': null } })
  assert.deepEqual(await nowhere.w.request('run.start', { kind: 'task', text: 'Do it' }), { error: 'no_workspace', reason: 'Open a workspace first.' })
  await done(nowhere.w)
})

test('run.start for a task launches with the task prompt; the run its session makes takes the start', async () => {
  const a = answers({ taskRun: false })
  const { w, get } = await mount(a.answers, { results: workspace })
  assert.deepEqual(await w.request('run.start', { kind: 'task', text: ' Update the README ' }), { started: true })
  assert.equal((w.host.calls.find((c) => c.method === 'agent.launch')?.params as { prompt: string }).prompt, runPromptFor({ kind: 'task', text: 'Update the README' }))
  assert.deepEqual((w.host.data().storage as { pendingTasks: unknown[] }).pendingTasks, [{ text: 'Update the README', at: new Date(NOW).toISOString(), workspace: 'wt_1' }])
  const list = a.answers['orca orchestration run-list'] as { result: { runs: unknown[] } }
  list.result.runs.push({ id: 'run_new', objective: 'Task: Update the README', coordinator_handle: COORDINATOR, created_at: new Date(NOW).toISOString() })
  const model = await get()
  const t = runOf(model, 'task:run_new')
  assert.deepEqual([t.startedBy, t.startedAt, t.state], ['start', new Date(NOW).toISOString(), 'Running'])
  const storage = w.host.data().storage as { pendingTasks: unknown[]; runs: Record<string, unknown> }
  assert.deepEqual(storage.pendingTasks, [])
  assert.ok(storage.runs['task:run_new'])
  await done(w)
})

test('a task start nobody picks up ends its wait after the grace', async () => {
  const pendingTasks = [{ text: 'old', at: new Date(NOW - 11 * 60_000).toISOString() }]
  const { w } = await mount(answers().answers, { storage: { pendingTasks } })
  assert.deepEqual((w.host.data().storage as { pendingTasks: unknown[] }).pendingTasks, [])
  await done(w)
})

test('run.remove hides the run, its activity and its status-bar line, and a later read keeps it hidden', async () => {
  const a = answers({ taskRun: false })
  const { w, get } = await mount(a.answers)
  a.state.tasks[1].status = 'completed'
  assert.ok((await get()).activity.some((e) => isRunEvent(e) && e.runId === ISSUE))
  assert.deepEqual(await w.request('run.remove', { runId: ISSUE_URL }), { removed: true })
  const model = await get()
  assert.deepEqual(model.runs, [] as Run[])
  assert.ok(!model.activity.some(isRunEvent))
  assert.equal((w.host.callsOf('statusBar.update').at(-1) as { text: string }).text, '#99 · 0 of 4 merged')
  assert.deepEqual(await w.request('run.remove', { runId: TASK }), { removed: true })
  assert.ok((w.host.data().storage as { runs: Record<string, { removed: string }> }).runs[TASK].removed)
  await done(w)
})

test('an issue run whose GitHub read fails shows the read error and logs nothing', async () => {
  const { w, model } = await mount({ ...answers({ taskRun: false }).answers, [ISSUE_READ]: () => { throw new Error('gh down') } })
  const issue = runOf(model, ISSUE)
  assert.deepEqual(issue.readError, { source: 'github', message: 'gh down' })
  assert.deepEqual([issue.title, issue.state], ['Third', 'Running'])
  assert.ok(!(w.host.data().storage as { runSnapshot?: Record<string, unknown> }).runSnapshot?.[ISSUE])
  await done(w)
})

test('run.start for a task: a second press with the same text does not launch again, at once or a moment later', async () => {
  const { w } = await mount(answers({ taskRun: false }).answers, { results: workspace })
  const both = await Promise.all([w.request('run.start', { kind: 'task', text: 'Fix it' }), w.request('run.start', { kind: 'task', text: 'Fix it' })])
  assert.deepEqual(both, [{ started: true }, { error: 'already_running', reason: 'task:Fix it is starting.' }])
  assert.deepEqual(await w.request('run.start', { kind: 'task', text: 'Fix it' }), { error: 'already_running', reason: 'This task was started a moment ago.' })
  assert.deepEqual(await w.request('run.start', { kind: 'task', text: 'Something else' }), { started: true })
  assert.equal(w.host.callsOf('agent.launch').length, 2)
  await done(w)
})

test('a rate limit on an issue read backs off; a status event does not read the issue again', async () => {
  const a = answers({ taskRun: false }).answers
  const { w, cli } = await mount({ ...a, [ISSUE_READ]: () => { throw new CliError('rate_limited', 'API rate limit exceeded') } })
  const reads = () => cli.calls.filter((c) => c.join(' ').startsWith(ISSUE_READ)).length
  const before = reads()
  await w.emit('agent.status.changed', { workspaceId: 'ws::/repo', paneKey: COORDINATOR_PANE, state: 'working', receivedAt: NOW })
  const model = (await w.request('epics.get', {})) as Model
  assert.equal(reads(), before)
  assert.deepEqual(runOf(model, ISSUE).readError, { source: 'github', message: 'API rate limit exceeded' })
  await done(w)
})

test('stored epic lines from before runs existed still load beside the run lines', async () => {
  const old = { type: 'Lane started', epicId: EPIC, ticketId: 'acme/app#1', at: '2026-12-06T01:00:00.000Z' }
  const a = answers({ taskRun: false })
  const { w, get } = await mount(a.answers, { storage: { activity: [old], snapshot: {} } })
  a.state.tasks[1].status = 'completed'
  const model = await get()
  assert.ok(model.activity.some((e) => !isRunEvent(e) && e.type === 'Lane started' && e.at === old.at))
  assert.ok(model.activity.some((e) => isRunEvent(e) && e.type === 'Step done'))
  await done(w)
})
