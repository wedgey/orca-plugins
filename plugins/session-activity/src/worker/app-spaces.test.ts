// The panel's model from `orca worktree ps`: work with no run, and a ticket worked by a task its title does not name.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Model } from '../model/types'
import { start } from './app'
import { fakeCli, fixture, focusOn } from './fixtures'
import { ASK_STEPS } from './runs'

const NOW = 1796521135408 + 60_000
const EPIC = 'acme/app#99'

const tree = (id: string, over: object = {}) => ({ id: `r1::/work/${id}`, path: `/work/${id}`, isArchived: false, linkedIssue: null, linkedItems: [], parentWorktreeId: null, lineage: null, ...over })
const run = 'run_x'
/** The task that made the lane is done; the one that works there now names the PR, not the ticket. */
const answers = (): Record<string, unknown> => ({
  'orca worktree ps': fixture('orca-worktree-ps.json'),
  'orca worktree list': { ok: true, result: { worktrees: [
    tree('epic', { linkedIssue: 99 }),
    tree('lane-one', { parentWorktreeId: 'r1::/work/epic', lineage: { parentWorktreeId: 'r1::/work/epic', orchestrationRunId: run, taskId: 'task_1' } }),
    tree('side', { parentWorktreeId: 'r1::/work/epic' }),
    tree('spur')
  ] } },
  'orca orchestration run-list': { ok: true, result: { runs: [{ id: run, objective: '1: first ticket', coordinator_handle: 'term_epic', created_at: '2026-12-06 01:00:00' }] } },
  'orca orchestration task-list': { ok: true, result: { tasks: [
    { id: 'task_1', task_title: '1: first ticket', status: 'completed', created_at: '2026-12-06 01:00:00' },
    { id: 'task_2', task_title: 'PR #77 review: 12 fixes', status: 'dispatched', created_at: '2026-12-06 01:10:00' }
  ] } },
  'orca orchestration worker-list': { ok: true, result: { workers: [] } },
  'orca orchestration inbox': { ok: true, result: { messages: [] } },
  'orca terminal list': { ok: true, result: { terminals: [{ handle: 'term_epic', tabId: 't1', leafId: 'l1', worktreeId: 'r1::/work/epic', worktreePath: '/work/epic', lastOutputAt: NOW }] } },
  'orca agent list': { ok: true, result: { agents: [] } },
  'orca terminal switch': { ok: true, result: {} },
  'gh repo view': { nameWithOwner: 'acme/app' },
  'gh api graphql': fixture('gh-epic-handwritten.json')
})

async function mount(name: string, over: Record<string, unknown> = {}) {
  const cli = fakeCli({ ...answers(), ...over })
  let app: { stop(): void } | undefined
  const module = { default: (orca: Parameters<typeof start>[0]) => void (app = start(orca, { cli, now: () => NOW, isHere: () => true })), deactivate: () => app?.stop() }
  const w = await mountWorker(module as never, { host: mockHost({ results: focusOn(`r1::/work/${name}`, `/work/${name}`) }), events: ['agent.status.changed', 'workspace.changed'] })
  return { w, cli, model: (await w.request('epics.get', {})) as Model }
}

test('a session with no ticket and no run shows as its workspace, and opens', async () => {
  const { w, cli, model } = await mount('spur')
  assert.deepEqual([model.epics, model.runs], [[], []])
  assert.equal(model.workspaces.length, 1)
  const [work] = model.workspaces
  assert.equal(work.title, 'Compare the two layouts')
  assert.equal(work.agent?.state, 'Working')
  assert.equal(work.shownIn, null)
  assert.deepEqual(await w.request('session.open', { kind: 'workspace', workspaceId: work.id }), { opened: true })
  assert.deepEqual(cli.calls.at(-1), ['orca', 'terminal', 'switch', '--terminal', 'term_spur', '--json'])
  assert.deepEqual(await w.request('session.open', { kind: 'workspace', workspaceId: 'gone' }), { opened: false, reason: 'This workspace has no session.' })
  await w.deactivate()
})

test('a ticket shows the agent in its workspace though its task names only the PR, and holds a lane', async () => {
  const { w, cli, model } = await mount('epic')
  const epic = model.epics.find((e) => e.id === EPIC)!
  const one = epic.tickets.find((t) => t.number === 1)!
  assert.equal(one.agent?.title, 'PR #77 review: 12 fixes')
  assert.equal(one.holdsLane, true)
  assert.equal(epic.counts.activeLanes, 1)
  assert.deepEqual(epic.tickets.filter((t) => t.number !== 1).map((t) => t.agent), epic.tickets.filter((t) => t.number !== 1).map(() => null), 'another repo’s #1 joins nothing')
  assert.deepEqual(model.workspaces.map((s) => [s.name, s.shownIn]), [['epic', EPIC], ['lane-one', one.id], ['side', null]])
  assert.deepEqual(await w.request('session.open', { kind: 'lane', ticketId: one.id }), { opened: true })
  assert.deepEqual(cli.calls.at(-1)?.slice(0, 5), ['orca', 'terminal', 'switch', '--terminal', 'term_one'])
  await w.deactivate()
})

test('a failed worktree ps keeps the rest of the panel, and the last workspaces it read', async () => {
  let fail = false
  const { w, model } = await mount('epic', { 'orca worktree ps': () => { if (fail) throw new Error('boom'); return fixture('orca-worktree-ps.json') } })
  fail = true
  const next = (await w.request('epics.refresh', {})) as Model
  assert.deepEqual(next.workspaces, model.workspaces)
  assert.equal(next.epics.length, 1)
  await w.deactivate()
})

test('a run list Orca does not answer leaves the stage unknown, logs nothing, and the next good read corrects it', async () => {
  let fail = true
  const good = answers()['orca orchestration run-list']
  const { w, model } = await mount('epic', { 'orca orchestration run-list': () => { if (fail) throw new Error('orca timed out'); return good } })
  const states = (m: Model) => m.epics.find((e) => e.id === EPIC)!.tickets.map((t) => t.state)
  assert.ok(states(model).includes('Unknown'))
  assert.ok(!states(model).some((s) => s === 'Queued' || s === 'Blocked'))
  assert.equal(model.epics.find((e) => e.id === EPIC)!.readError?.source, 'orca')
  assert.deepEqual(model.activity, [])
  fail = false
  const next = (await w.request('epics.refresh', {})) as Model
  assert.ok(!states(next).includes('Unknown'))
  assert.ok(next.activity.length > 0)
  fail = true
  const later = (await w.request('epics.refresh', {})) as Model
  assert.deepEqual(states(later), states(next), 'a later failure keeps the last run')
  await w.deactivate()
})

test("an agent that waits in a merged ticket's workspace gets a card, as the ticket says only Merged", async () => {
  const ps = fixture('orca-worktree-ps.json')
  ps.result.worktrees[1].agents[0].state = 'waiting'
  const gh = fixture('gh-epic-handwritten.json')
  for (const n of gh.data.repository.issue.subIssues.nodes) if (n.number === 1) n.state = 'CLOSED'
  const { w, model } = await mount('epic', { 'orca worktree ps': ps, 'gh api graphql': gh })
  assert.equal(model.epics[0].tickets.find((t) => t.number === 1)?.state, 'Merged')
  assert.deepEqual(model.workspaces.filter((s) => s.name === 'lane-one').map((s) => [s.shownIn, s.agent?.state]), [[null, 'Needs you']])
  await w.deactivate()
})

test("a subtask's workspace works its ticket, and gives the subtask its state and PR", async () => {
  const gh = fixture('gh-epic-handwritten.json')
  gh.data.repository.issue.subIssues.nodes.find((n: { number: number }) => n.number === 1).subIssues = { nodes: [21, 22].map((n) => ({ number: n, title: `Part ${n}`, url: `https://github.com/acme/app/issues/${n}`, state: 'OPEN', stateReason: null })) }
  const list = answers()['orca worktree list'] as { result: { worktrees: { id: string; lineage: unknown }[] } }
  const ps = fixture('orca-worktree-ps.json')
  const lane = ps.result.worktrees.find((r: { worktreeId: string }) => r.worktreeId === 'r1::/work/lane-one')
  Object.assign(lane, { linkedIssue: 21, linkedItems: [], linkedPR: { number: 80, url: 'https://github.com/acme/app/pull/80', title: 'Part 21', state: 'open' } })
  for (const linkedIssue of [null, 1]) {
  // The contract makes a lane link its ticket, which then reads as an epic of its own.
  Object.assign(list.result.worktrees.find((t) => t.id === 'r1::/work/lane-one')!, { linkedIssue })
  const own = structuredClone(gh)
  Object.assign(own.data.repository.issue, { number: 1, url: 'https://github.com/acme/app/issues/1' }, { subIssues: { nodes: gh.data.repository.issue.subIssues.nodes.find((n: { number: number }) => n.number === 1).subIssues.nodes.map((n: object) => ({ ...n, blockedBy: { nodes: [] }, closedByPullRequestsReferences: { nodes: [] } })) } })
  const { w, model } = await mount('epic', { 'gh api graphql': (args: string[]) => (args.some((x) => /^(n|number)=1$/.test(x)) ? own : gh), 'orca worktree ps': ps, 'orca worktree list': list })
  const one = model.epics.find((e) => e.id === EPIC)!.tickets.find((t) => t.number === 1)!
  assert.deepEqual(one.subtasks?.map((s) => [s.id, s.state, s.pr?.number]), [['acme/app#21', 'Doing', 80], ['acme/app#22', 'To do', undefined]])
  assert.equal(one.agent?.state, 'Working')
  assert.equal(one.holdsLane, true)
  assert.equal(model.workspaces.find((s) => s.name === 'lane-one')?.shownIn, one.id)
  assert.equal(model.lanes.inUse, 1, 'one lane, not one per epic that shows it')
  await w.deactivate()
  }
})

/** The session in `spur` made a run that names nothing. */
const ownList = (): Record<string, unknown> => ({
  'orca orchestration run-list': { ok: true, result: { runs: [
    { id: 'run_old', objective: 'Earlier work', coordinator_handle: 'term_spur', created_at: '2026-12-06 00:30:00' },
    { id: 'run_own', objective: 'Compare the layouts', coordinator_handle: 'term_spur', created_at: '2026-12-06 01:00:00' },
    { id: 'run_gone', objective: 'A closed session', coordinator_handle: 'term_closed', created_at: '2026-12-06 01:00:00' }
  ] } },
  'orca terminal list': { ok: true, result: { terminals: [{ handle: 'term_spur', agentIdentity: 'claude', tabId: 't9', leafId: 'l9', worktreeId: 'r1::/work/spur', worktreePath: '/work/spur', lastOutputAt: NOW }] } },
  'orca terminal send': { ok: true, result: {} }
})

test('the tasks of a run that names no ticket are the to-do list of its session; only the newest run of an open session is read', async () => {
  const { w, cli, model } = await mount('spur', ownList())
  assert.deepEqual(model.runs, [])
  assert.deepEqual(model.workspaces[0].steps?.map((s) => [s.title, s.state]), [['1: first ticket', 'Done'], ['PR #77 review: 12 fixes', 'Doing']])
  assert.deepEqual([...new Set(cli.calls.filter((c) => c[2] === 'task-list').map((c) => c[4]))], ['run_own'])
  await w.deactivate()
})

test('steps.ask sends the session one prompt, and never one that waits for you', async () => {
  const ps = fixture('orca-worktree-ps.json')
  const answer: Record<string, unknown> = { ...ownList(), 'orca orchestration run-list': { ok: true, result: { runs: [] } } }
  const terminal = (answer['orca terminal list'] as { result: { terminals: { agentIdentity: string | null }[] } }).result.terminals[0]
  terminal.agentIdentity = null
  const { w, cli, model } = await mount('spur', { ...answer, 'orca worktree ps': () => ps })
  const { id, todo } = model.workspaces[0]
  assert.equal(todo, 'ask')
  assert.equal(((await w.request('steps.ask', { workspaceId: id })) as { sent: boolean }).sent, false, 'a shell would run the prompt')
  terminal.agentIdentity = 'claude'
  assert.deepEqual(await w.request('steps.ask', { workspaceId: id }), { sent: true })
  assert.deepEqual(cli.calls.at(-1), ['orca', 'terminal', 'send', '--terminal', 'term_spur', '--text', ASK_STEPS, '--enter', '--json'])
  assert.equal(((await w.request('epics.get', {})) as Model).workspaces[0].todo, 'asked')
  assert.ok(ASK_STEPS.includes('--objective "Task: '), 'the prefix that shows the run as a card')
  for (const row of ps.result.worktrees) for (const a of row.agents ?? []) if (a.address === 'term_spur') a.state = 'waiting'
  assert.deepEqual(await w.request('steps.ask', { workspaceId: id }), { sent: false, reason: 'The session waits for you. Answer it first.' })
  assert.equal(cli.calls.filter((c) => c[2] === 'send').length, 1)
  await w.deactivate()
})

test("link.open opens a web link in Orca's browser beside the focused workspace; anything else is refused", async () => {
  let fail = false
  const { w, cli } = await mount('spur', { 'orca tab create': () => (fail ? { ok: false, error: { message: 'No desktop shows this host.' } } : { ok: true, result: {} }) })
  const url = 'https://github.com/acme/app/issues/1'
  assert.deepEqual(await w.request('link.open', { url }), { opened: true })
  assert.deepEqual(cli.calls.at(-1), ['orca', 'tab', 'create', '--url', url, '--worktree', 'id:r1::/work/spur', '--focus', '--json'])
  const calls = cli.calls.length
  assert.equal(((await w.request('link.open', { url: 'file:///etc/passwd' })) as { opened: boolean }).opened, false)
  assert.equal(cli.calls.length, calls)
  fail = true
  assert.deepEqual(await w.request('link.open', { url }), { opened: false, reason: 'No desktop shows this host.' })
  await w.deactivate()
})

test('a session that coordinates a run the panel shows is never asked for a second list', async () => {
  const ps = fixture('orca-worktree-ps.json')
  const spur = ps.result.worktrees.find((r: { worktreeId: string }) => r.worktreeId === 'r1::/work/spur')
  spur.agents.push({ ...spur.agents[0], address: 'term_two', paneKey: 't8:l8' })
  const terminals = ['spur', 'two'].map((n, i) => ({ handle: `term_${n}`, agentIdentity: 'claude', tabId: `t${9 - i}`, leafId: `l${9 - i}`, worktreeId: 'r1::/work/spur', worktreePath: '/work/spur', lastOutputAt: NOW }))
  const runs = ['spur', 'two'].map((n, i) => ({ id: `run_${n}`, objective: `Task: ${n}`, coordinator_handle: `term_${n}`, created_at: `2026-12-06 01:0${i}:00` }))
  const { w, cli, model } = await mount('spur', { 'orca worktree ps': ps, 'orca terminal list': { ok: true, result: { terminals } }, 'orca orchestration run-list': { ok: true, result: { runs } }, 'orca terminal send': { ok: true, result: {} } })
  assert.equal(model.runs.length, 2)
  const other = model.workspaces.find((s) => s.id.endsWith('|others'))!
  assert.equal(other.todo, undefined)
  assert.deepEqual(await w.request('steps.ask', { workspaceId: other.id }), { sent: false, reason: 'This session already has a list.' })
  assert.equal(cli.calls.some((c) => c[2] === 'send'), false)
  await w.deactivate()
})
