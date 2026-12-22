// The panel's model from `orca worktree ps`: work with no run, and a ticket worked by a task its title does not name.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Model } from '../model/types'
import { start } from './app'
import { fakeCli, fixture, focusOn } from './fixtures'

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
