import { assert, test } from 'orca/testing'
import { CliError } from './cli'
import { fakeCli, fixture } from './fixtures'
import { asksOf, isoOf, locate, orca, readAgents, readLinks, readRun, readRuns, readTerminalList, readTerminals, type OrcaDispatch } from './orca'

const DISPATCH = 'ctx_580a51d77160'
const LANE = 'term_dde4f306-6374-44b0-b9cb-364188d9ae9d'
const COORDINATOR = 'term_3ffa7f47-a901-41d4-b024-931b3e2b03af'

const recorded = (workerList = 'orca-worker-list-asking.json') =>
  fakeCli({
    'orca orchestration run-list': fixture('orca-run-list-full.json'),
    'orca terminal list': fixture('orca-terminal-list.json'),
    'orca orchestration task-list': fixture('orca-task-list-full.json'),
    'orca orchestration worker-list': fixture(workerList),
    'orca orchestration inbox': fixture('orca-inbox.json'),
    'orca orchestration worker-show': fixture('orca-worker-show-full.json')
  })

test("Orca's zone-less UTC time reads as UTC", () => {
  assert.equal(isoOf('2026-12-06 01:35:54'), '2026-12-06T01:35:54.000Z')
  assert.equal(isoOf('2026-12-06T01:35:46Z'), '2026-12-06T01:35:46.000Z')
  assert.equal(isoOf(null), null)
})

test('an ok:false answer throws its message', async () => {
  const cli = fakeCli({ 'orca orchestration reply': fixture('orca-reply-no-from.json') })
  await assert.rejects(orca(cli, ['orchestration', 'reply']), (e: unknown) => e instanceof CliError && e.code === 'failed')
})

test('recorded: runs with their coordinator, and terminals with their last output', async () => {
  const cli = recorded()
  const runs = await readRuns(cli)
  assert.deepEqual(runs[0], { id: 'run_a270521eb439', objective: 'spike18 scratch run (delete me)', coordinator: COORDINATOR, createdAt: '2026-12-06T01:35:46.000Z' })
  assert.equal(runs[1].coordinator, null)
  assert.equal((await readTerminals(cli))[LANE], 1796521135408)
  assert.ok(cli.calls.every((c) => c.at(-1) === '--json'))
})

test('recorded: a terminal names its pane, folder, branch and agent; the agent list gives each pane its state and last message', async () => {
  const { panes } = await readTerminalList(recorded())
  assert.deepEqual(panes[LANE], { paneKey: '9af2319b-237c-4ee8-a2f0-c76aa4f05283:c351512b-95f2-4eaf-97a9-4c9c2cfd2efc', worktreeId: '6e653439-2257-4ece-80f9-93371d69f690::/var/tmp/spike18/repo', path: '/var/tmp/spike18/repo', branch: 'main', agent: 'claude' })
  assert.equal(panes[COORDINATOR].agent, null)
  const agents = await readAgents(fakeCli({ 'orca agent list': fixture('orca-agent-list.json') }))
  assert.deepEqual(agents['9af2319b-237c-4ee8-a2f0-c76aa4f05283:c351512b-95f2-4eaf-97a9-4c9c2cfd2efc'], { state: 'waiting', message: null, updatedAt: 1796520964531 })
})

test('a task reads its deps from the JSON string, and a bad one as none', async () => {
  const tasks = fixture('orca-task-list-full.json')
  tasks.result.tasks[0].deps = '["task_a","task_b"]'
  const cli = fakeCli({ 'orca orchestration task-list': tasks, 'orca orchestration worker-list': { ok: true, result: { workers: [] } }, 'orca orchestration inbox': { ok: true, result: { messages: [] } } })
  const run = { id: 'run_1', objective: '', coordinator: null, createdAt: '' }
  assert.deepEqual((await readRun(cli, run, {}, new Map())).tasks[0].deps, ['task_a', 'task_b'])
  tasks.result.tasks[0].deps = 'not json'
  assert.deepEqual((await readRun(cli, run, {}, new Map())).tasks[0].deps, [])
})

test('recorded: a run reads its task, its asking lane with the launch profile, and both kinds of ask', async () => {
  const cli = recorded()
  const [run] = await readRuns(cli)
  const cache = new Map<string, OrcaDispatch>()
  const state = await readRun(cli, run, {}, cache)
  assert.deepEqual(state.tasks[0], {
    id: 'task_ab83ece1aa90',
    title: 'spike18 probe',
    spec: state.tasks[0].spec,
    status: 'dispatched',
    result: null,
    dispatchId: DISPATCH,
    parentId: null,
    deps: [],
    createdAt: '2026-12-06T01:35:54.000Z'
  })
  assert.deepEqual(state.workers, [{ dispatchId: DISPATCH, taskId: 'task_ab83ece1aa90', live: true, attention: ['input'], terminal: LANE }])
  assert.deepEqual(state.dispatches[DISPATCH], {
    profile: { agent: 'claude', model: 'claude-haiku-4-5', effort: 'low' },
    dispatchedAt: '2026-12-06T01:35:54.000Z',
    paneKey: '9af2319b-237c-4ee8-a2f0-c76aa4f05283:c351512b-95f2-4eaf-97a9-4c9c2cfd2efc',
    failure: null
  })
  const question = state.asks.find((a) => a.kind === 'question')
  assert.deepEqual(question, { kind: 'question', id: 'msg_9f6afae3772d', dispatchId: DISPATCH, text: 'spike18: did this question reach the coordinator?', at: '2026-12-06T01:38:25.000Z' })
  const approvals = state.asks.filter((a) => a.kind === 'approval')
  assert.equal(approvals.length, 2)
  assert.equal(approvals[0].kind === 'approval' && approvals[0].approvalId, approvals[1].kind === 'approval' && approvals[1].approvalId)
  assert.deepEqual(approvals.map((a) => a.kind === 'approval' && a.open), [false, false], 'answered at 01:38; opened at 01:36 and the lane asked again at 01:38:25')

  await readRun(cli, run, {}, cache)
  assert.equal(cli.calls.filter((c) => c[2] === 'worker-show').length, 1, 'worker-show runs once per dispatch')
})

test('recorded: a stopped lane is not live, and its worker-show is read again for its failure', async () => {
  const live = recorded()
  const [run] = await readRuns(live)
  const cache = new Map<string, OrcaDispatch>()
  await readRun(live, run, {}, cache)
  const stopped = fakeCli({
    'orca orchestration task-list': fixture('orca-task-list-full.json'),
    'orca orchestration worker-list': fixture('orca-worker-list-stopped.json'),
    'orca orchestration inbox': fixture('orca-inbox.json'),
    'orca orchestration worker-show': fixture('orca-worker-show-stopped.json')
  })
  const state = await readRun(stopped, run, {}, cache)
  assert.equal(state.workers[0].live, false)
  assert.deepEqual(state.workers[0].attention, [])
  assert.equal(state.dispatches[state.workers[0].dispatchId].failure, 'stopped')
  await readRun(stopped, run, {}, cache)
  assert.equal(stopped.calls.filter((c) => c[2] === 'worker-show').length, 1, 'a stopped dispatch is read once more, then kept')
})

test('a stopped lane whose dispatch has not settled is read again', async () => {
  const [run] = await readRuns(recorded())
  const cache = new Map<string, OrcaDispatch>()
  const unsettled = fakeCli({
    'orca orchestration task-list': fixture('orca-task-list-full.json'),
    'orca orchestration worker-list': fixture('orca-worker-list-stopped.json'),
    'orca orchestration inbox': fixture('orca-inbox.json'),
    'orca orchestration worker-show': fixture('orca-worker-show-full.json')
  })
  await readRun(unsettled, run, {}, cache)
  await readRun(unsettled, run, {}, cache)
  assert.equal(unsettled.calls.filter((c) => c[2] === 'worker-show').length, 2)
})

test('locate keeps the local error when every saved environment fails or stops answering', async () => {
  const cli = fakeCli({
    'orca worktree show': (args: string[]) =>
      args.includes('env_off') ? new Promise(() => {}) : { ok: false, error: { message: args.includes('--environment') ? 'unknown' : 'selector_not_found' } },
    'orca environment list': { ok: true, result: { environments: [{ id: 'env_off' }, { id: 'env_other' }] } }
  })
  await assert.rejects(locate(cli, 'wt_1', 10), /selector_not_found/)
})

test('readLinks: the GitHub issues each live worktree links, from either link field; archived rows drop, unlinked ones stay with no links', async () => {
  const cli = fakeCli({
    'orca worktree list': { ok: true, result: { worktrees: [
      { path: '/w/a', projectId: 'github:acme/app', linkedIssue: 832, linkedItems: [{ provider: 'github', type: 'issue', number: 832 }, { provider: 'github', type: 'pr', number: 9 }], isArchived: false },
      { path: '/w/b', projectId: null, linkedIssue: null, linkedItems: [{ provider: 'github', type: 'issue', number: 7 }] },
      { path: '/w/c', projectId: 'github:acme/app', linkedIssue: 5, isArchived: true },
      { path: '/w/d', projectId: 'github:acme/app', linkedIssue: null, linkedItems: [] },
      { path: '/w/e', projectId: 'github:acme/shop', linkedIssue: null, linkedItems: [{ provider: 'jira', type: 'issue', number: 0, identifier: 'SHOP-40', url: 'https://example.atlassian.net/browse/SHOP-40', jiraIdentifier: 'SHOP-40' }], linkedWorkItem: { provider: 'jira', type: 'issue', number: 0, url: 'https://example.atlassian.net/browse/SHOP-40', jiraIdentifier: 'SHOP-40' } },
      { path: '/w/f', projectId: 'github:acme/shop', linkedIssue: null, linkedWorkItem: { provider: 'jira', type: 'issue', number: 0, url: 'https://example.atlassian.net/browse/SHOP-50' } }
    ] } }
  })
  const none = { id: null, runs: [], parent: null, run: null, task: null, identity: null, instanceId: null, address: null }
  assert.deepEqual(await readLinks(cli), [
    { ...none, path: '/w/a', projectId: 'github:acme/app', issues: [832], jira: [] },
    { ...none, path: '/w/b', projectId: null, issues: [7], jira: [] },
    { ...none, path: '/w/d', projectId: 'github:acme/app', issues: [], jira: [] },
    { ...none, path: '/w/e', projectId: 'github:acme/shop', issues: [], jira: [{ key: 'SHOP-40', url: 'https://example.atlassian.net/browse/SHOP-40' }] },
    { ...none, path: '/w/f', projectId: 'github:acme/shop', issues: [], jira: [{ key: 'SHOP-50', url: 'https://example.atlassian.net/browse/SHOP-50' }] }
  ])
})

test('readLinks: a linking worktree lists the runs of the worktrees made from it, archived ones too; each live lane names its parent and run; each row keeps its identity', async () => {
  const parent = 'repo1::/w/shop'
  const lane = (n: number, extra: Record<string, unknown> = {}) => ({
    id: `repo1::/w/shop-${n}`, path: `/w/shop-${n}`, projectId: 'github:acme/shop', linkedItems: [], parentWorktreeId: parent,
    lineage: { origin: 'orchestration', orchestrationRunId: `run_${n % 2}`, taskId: `task_${n}`, parentWorktreeId: parent }, ...extra
  })
  const cli = fakeCli({
    'orca worktree list': { ok: true, result: { worktrees: [
      { id: parent, path: '/w/shop', projectId: 'github:acme/shop', linkedItems: [{ provider: 'jira', identifier: 'SHOP-40', url: 'https://example.atlassian.net/browse/SHOP-40' }], childWorktreeIds: [],
        identity: { key: 'wt2:local:inst_1', executionHostId: 'local', instanceId: 'inst_1' }, instanceId: 'inst_1', hostId: 'local', address: { environment: 'local', worktree: 'identity:wt2:local:inst_1' } },
      lane(1), lane(2), lane(3, { isArchived: true }),
      { id: 'repo1::/w/other', path: '/w/other', linkedItems: [], parentWorktreeId: parent }
    ] } }
  })
  const lanes = { projectId: 'github:acme/shop', issues: [], jira: [], runs: [], parent, identity: null, instanceId: null, address: null }
  assert.deepEqual(await readLinks(cli), [
    { id: parent, path: '/w/shop', projectId: 'github:acme/shop', issues: [], jira: [{ key: 'SHOP-40', url: 'https://example.atlassian.net/browse/SHOP-40' }], runs: ['run_1', 'run_0'], parent: null, run: null, task: null,
      identity: 'wt2:local:inst_1', instanceId: 'inst_1', address: 'identity:wt2:local:inst_1' },
    { ...lanes, id: 'repo1::/w/shop-1', path: '/w/shop-1', run: 'run_1', task: 'task_1' },
    { ...lanes, id: 'repo1::/w/shop-2', path: '/w/shop-2', run: 'run_0', task: 'task_2' },
    { ...lanes, id: 'repo1::/w/other', path: '/w/other', projectId: null, run: null, task: null }
  ])
})

const msg = (id: string, type: string, from: string, to: string, at: string, payload: unknown = null, thread: string | null = null) =>
  ({ id, type, from_handle: from, to_handle: to, thread_id: thread, created_at: at, payload: payload && JSON.stringify(payload) })
const question = msg('msg_q', 'question', 'dispatch:ctx_a', 'run:run_r', '2026-12-09 10:00:00', { taskId: 't_1', dispatchId: 'ctx_a', question: 'Which API?', options: [] }, 'msg_q')
const approval = (at: string) =>
  msg('msg_e', 'escalation', 'term_w', 'run:run_r', at, { taskId: 't_1', dispatchId: 'ctx_a', handle: 'term_w', approval: { approvalId: 'apr_1', state: 'open', summary: { title: 'Allow Bash?' } } })

test('asksOf: a question with a reply in its thread to the dispatch is answered and dropped, whoever replied', () => {
  assert.equal(asksOf([question]).length, 1)
  const reply = msg('msg_r', 'status', 'run:run_r', 'dispatch:ctx_a', '2026-12-09 10:10:00', null, 'msg_q')
  assert.deepEqual(asksOf([reply, question]), [])
  assert.deepEqual(asksOf([{ ...reply, from_handle: 'term_x' }, question]), [], "Orca's own fallback reply")
  assert.equal(asksOf([{ ...reply, thread_id: 'msg_other' }, question]).length, 1, 'another thread')
  assert.equal(asksOf([{ ...reply, to_handle: 'dispatch:ctx_b' }, question]).length, 1, 'to another dispatch')
})

test('asksOf: an open approval closes once its dispatch sends a later status, report or question', () => {
  const open = (msgs: any[]) => asksOf(msgs).find((a) => a.kind === 'approval')
  assert.equal(open([approval('2026-12-09 10:00:00')])?.kind === 'approval' && open([approval('2026-12-09 10:00:00')])!.open, true)
  for (const type of ['status', 'worker_done', 'question']) {
    const later = msg(`msg_${type}`, type, 'dispatch:ctx_a', 'run:run_r', '2026-12-09 10:05:00', { dispatchId: 'ctx_a' })
    const a = open([later, approval('2026-12-09 10:00:00')])
    assert.equal(a?.kind === 'approval' && a.open, false, type)
  }
  const earlier = msg('msg_s', 'status', 'dispatch:ctx_a', 'run:run_r', '2026-12-09 09:55:00')
  const fromOther = msg('msg_s2', 'status', 'dispatch:ctx_b', 'run:run_r', '2026-12-09 10:05:00')
  const coordinator = msg('msg_s3', 'status', 'run:run_r', 'dispatch:ctx_a', '2026-12-09 10:05:00')
  for (const m of [earlier, fromOther, coordinator]) {
    const a = open([m, approval('2026-12-09 10:00:00')])
    assert.equal(a?.kind === 'approval' && a.open, true, m.id)
  }
})

test('asksOf: a lost worker\'s escalation is no ask', () => {
  const lost = msg('msg_l', 'escalation', 'term_w', 'run:run_r', '2026-12-09 10:00:00', { taskId: 't_1', dispatchId: 'ctx_a', handle: 'term_w', stopReason: 'lost' })
  assert.deepEqual(asksOf([lost]), [])
})
