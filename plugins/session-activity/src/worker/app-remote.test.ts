// The owner's setup: every workspace on a host behind a saved environment, focused by identity, whose reads can come late or fail.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Model } from '../model/types'
import { start } from './app'
import { fakeCli, fixture } from './fixtures'
const envOf = (a: string[]) => (a.includes('--environment') ? a[a.indexOf('--environment') + 1] : null)
const NOW = 1796521135408 + 60_000
const on = (v: any, none: any) => (args: string[]) => (envOf(args) ? v : none)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const none = (k: string) => ({ ok: true, result: { [k]: [] } })
const epicAns = () => {
  const g = fixture('gh-epic-handwritten.json')
  for (const n of g.data.repository.issue.subIssues.nodes) { if (n.number === 4) { n.blockedBy && (n.blockedBy = { nodes: [] }) } }
  return g
}
const tree = (id: string, over: object = {}) => ({ id: `r1::/work/${id}`, path: `/work/${id}`, isArchived: false, linkedIssue: null, linkedItems: [], projectId: 'github:acme/app', parentWorktreeId: null, lineage: null, identity: { key: `wt2:local:i-${id}`, instanceId: `i-${id}` }, ...over })
const tasks = { ok: true, result: { tasks: [{ id: 'task_1', task_title: '#4 fourth', status: 'dispatched', dispatch_id: 'd1', created_at: '2026-12-06 01:00:00' }] } }
const base = (objective: string) => ({
  'orca environment list': { ok: true, result: { environments: [{ id: 'env_ssh', name: 'dev' }] } },
  'orca worktree show': (args: string[]) => { if (!envOf(args)) throw new Error('nf'); return { ok: true, result: { worktree: { projectId: 'github:acme/app' } } } },
  'orca worktree ps': on(fixture('orca-worktree-ps.json'), none('worktrees')),
  'orca worktree list': on({ ok: true, result: { worktrees: [tree('epic', { linkedIssue: 99 }), tree('lane-one', { parentWorktreeId: 'r1::/work/epic', lineage: { parentWorktreeId: 'r1::/work/epic', orchestrationRunId: 'run_x', taskId: 'task_1' } })] } }, none('worktrees')),
  'orca orchestration run-list': on({ ok: true, result: { runs: [{ id: 'run_x', objective, coordinator_handle: 'term_epic', created_at: '2026-12-06 01:00:00' }] } }, none('runs')),
  'orca orchestration task-list': tasks as any,
  'orca orchestration worker-list': { ok: true, result: { workers: [{ dispatchId: 'd1', taskId: 'task_1', liveness: 'live', attention: [], terminal: 'term_one' }] } },
  'orca orchestration worker-show': { ok: true, result: { dispatch: { dispatchedAt: '2026-12-06 01:00:00', assigneePaneKey: 't2:l2', status: 'dispatched' } } },
  'orca orchestration inbox': none('messages'),
  'orca terminal list': on({ ok: true, result: { terminals: [{ handle: 'term_epic', tabId: 't1', leafId: 'l1', worktreeId: 'r1::/work/epic', worktreePath: '/work/epic', lastOutputAt: NOW }, { handle: 'term_one', tabId: 't2', leafId: 'l2', worktreeId: 'r1::/work/lane-one', worktreePath: '/work/lane-one', lastOutputAt: NOW }] } }, none('terminals')),
  'orca agent list': none('agents'),
  'gh repo view': { nameWithOwner: 'acme/app' },
  'gh api graphql': epicAns()
}) as Record<string, any>
async function mount(name: string, a: Record<string, any>, storage: Record<string, unknown> = {}, hostName = 'local') {
  const cli = fakeCli(a)
  let app: { stop(): void } | undefined
  const module = { default: (orca: any) => { const o = { ...orca, storage: { get: async (x: string) => storage[x] ?? null, set: async (x: string, v: any) => { storage[x] = structuredClone(v) } } }; app = start(o, { cli, now: () => NOW, isHere: () => false, softMs: 300 }) }, deactivate: () => app?.stop() }
  const host = mockHost({ results: { 'workspace.readContext': { workspaceId: `identity:wt2:${hostName}:i-${name}`, branch: 'main', displayName: name, terminals: [] }, 'workspace.list': { workspaces: [], truncated: false }, 'notifications.show': { delivered: true } } } as any)
  const w = await mountWorker(module as never, { host, events: ['agent.status.changed', 'workspace.changed'] })
  return { w, storage, cli, model: (await w.request('epics.get', {})) as Model }
}
const four = (m: Model) => m.epics[0].tickets.find((t) => t.number === 4)!
const started = (m: Model) => m.activity.filter((a) => a.type === 'Lane started').length
const linked = 'https://github.com/acme/app/issues/99 E'

test('a session on the host shows as its workspace and opens through its environment', async () => {
  const { w, cli, model } = await mount('spur', { ...base('x'), 'orca terminal switch': { ok: true, result: {} } })
  assert.deepEqual(model.workspaces.map((s) => [s.name, s.agent?.state]), [['spur', 'Working']])
  assert.deepEqual(await w.request('session.open', { kind: 'workspace', workspaceId: model.workspaces[0].id }), { opened: true })
  assert.ok(cli.calls.some((c) => c.join(' ').includes('terminal switch --terminal term_spur') && envOf(c) === 'env_ssh'))
  await w.deactivate()
})

test("a link on a host opens by a command run on the host, by the host's own workspace id; a server without SSH falls back to open-url", async () => {
  const answer = { create: true, openUrl: true }
  const ok = { ok: true, result: {} }
  const no = (message: string) => ({ ok: false, error: { message } })
  const { w, cli } = await mount('spur', {
    ...base('x'),
    'orca tab create': (args: string[]) => (envOf(args) ? no('Browser automation is unavailable on this host.') : !answer.create ? no('dev: Connection refused') : args[args.indexOf('--worktree') + 1] === 'id:r1::/work/spur' ? ok : no('selector_not_found')),
    'orca open-url': () => (answer.openUrl ? ok : no('No paired Orca desktop.'))
  }, {}, 'ssh%3Adev')
  const open = () => w.request('link.open', { url: 'https://github.com/acme/app/issues/1' })
  const tried = () => cli.calls.map((c, i) => [c[1], cli.via[i], envOf(c)]).filter(([c]) => c === 'tab' || c === 'open-url')
  assert.deepEqual(await open(), { opened: true })
  assert.deepEqual(tried(), [['tab', 'env_ssh', null]])
  answer.create = false
  assert.deepEqual(await open(), { opened: true })
  assert.deepEqual(tried().at(-1), ['open-url', null, 'env_ssh'])
  answer.openUrl = false
  assert.deepEqual(await open(), { opened: false, reason: 'dev: Connection refused' })
  await w.deactivate()
})

test('a restart whose run read comes late never says Queued and logs no second start', async () => {
  const s: Record<string, unknown> = {}
  const a = await mount('epic', base('do the work'), s)
  assert.equal(four(a.model).state, 'Running')
  const before = started(a.model)
  await a.w.deactivate()
  const b = await mount('epic', { ...base('do the work'), 'orca orchestration task-list': async () => { await wait(600); return tasks } }, s)
  assert.equal(four(b.model).state, 'Unknown')
  await wait(1200)
  const later = (await b.w.request('epics.get', {})) as Model
  assert.equal(four(later).state, 'Running')
  assert.equal(started(later), before)
  await b.w.deactivate()
})

test("a host's failed run list shows as the epic's read error and keeps the notices shown", async () => {
  const key = 'acme/app#99|needs|acme/app#4|2026-12-06T01:00:00.000Z'
  const { w, storage, model } = await mount('epic', { ...base(linked), 'orca orchestration run-list': (args: string[]) => { if (envOf(args)) throw new Error('orca failed'); return none('runs') } }, { notified: [key] })
  assert.equal(four(model).state, 'Unknown')
  assert.equal(model.epics[0].readError?.source, 'orca')
  await wait(100)
  assert.deepEqual(storage.notified, [key])
  await w.deactivate()
})

test('a host whose workspaces cannot be read says so', async () => {
  const { w, model } = await mount('spur', { ...base('x'), 'orca worktree ps': (args: string[]) => { if (envOf(args)) throw new Error('unknown'); return none('worktrees') } })
  assert.deepEqual([model.workspaces, model.workspacesError], [[], { lastReadAt: null }])
  await w.deactivate()
})

test("another session in the epic's workspace is a card of its own, not the orchestrator", async () => {
  const ps = fixture('orca-worktree-ps.json')
  ps.result.worktrees[0].agents.push({ paneKey: 't9:l9', address: 'term_docs', state: 'working', agentType: 'claude', prompt: 'Fix the docs typo', stateStartedAt: 1796521000000, hasLivePty: true })
  const { w, cli, model } = await mount('epic', { ...base(linked), 'orca worktree ps': on(ps, none('worktrees')), 'orca terminal switch': { ok: true, result: {} } })
  const [own, other] = model.workspaces
  assert.deepEqual([own.shownIn, own.agent?.title, other.shownIn, other.title], ['acme/app#99', 'Run the epic', null, 'Fix the docs typo'])
  assert.notEqual(own.id, other.id)
  await w.request('session.open', { kind: 'workspace', workspaceId: other.id })
  assert.ok(cli.calls.some((c) => c.join(' ').includes('--terminal term_docs')))
  await w.deactivate()
})

test('a slow host does not flap an epic whose lanes were made by a run that names other work', async () => {
  let slow = false
  const b = base('Issue: https://github.com/acme/app/issues/50 Other work')
  const list = b['orca orchestration run-list']
  const { w, model } = await mount('epic', { ...b, 'orca orchestration run-list': async (args: string[]) => { if (slow && envOf(args)) await wait(500); return list(args) } })
  const at = (m: Model) => four(m).state
  const states = [at(model)]
  slow = true
  for (let i = 0; i < 2; i++) {
    await w.emit('agent.status.changed', { workspaceId: 'x', paneKey: 'p', state: 'working', receivedAt: NOW })
    states.push(at((await w.request('epics.get', {})) as Model))
    await wait(700)
    states.push(at((await w.request('epics.get', {})) as Model))
  }
  assert.deepEqual([...new Set(states)], [states[0]], states.join(', '))
  assert.notEqual(states[0], 'Unknown')
  await w.deactivate()
})

test('an epic with no run: its waiting session opens and the other session has a card', async () => {
  const ps = fixture('orca-worktree-ps.json')
  ps.result.worktrees[0].agents[0].state = 'waiting'
  ps.result.worktrees[0].agents.push({ paneKey: 't9:l9', address: 'term_docs', state: 'working', agentType: 'claude', prompt: 'Fix the docs typo', stateStartedAt: 1796521000000, hasLivePty: true })
  const { w, cli, model } = await mount('epic', { ...base('x'), 'orca orchestration run-list': none('runs'), 'orca worktree ps': on(ps, none('worktrees')), 'orca terminal switch': { ok: true, result: {} } })
  const [own, other] = model.workspaces
  assert.deepEqual([own.shownIn, own.agent?.state, other.shownIn, other.title], ['acme/app#99', 'Needs you', null, 'Fix the docs typo'])
  assert.deepEqual(await w.request('session.open', { kind: 'workspace', workspaceId: own.id }), { opened: true })
  assert.ok(cli.calls.some((c) => c.join(' ').includes('--terminal term_epic')))
  await w.deactivate()
})

test("a workspace on this computer never shows a remote host's error", async () => {
  const ps = (args: string[]) => { if (envOf(args)) throw new Error('unknown'); return fixture('orca-worktree-ps.json') }
  const { w, model } = await mount('spur', { ...base('x'), 'orca worktree ps': ps }, { environments: ['env_ssh'] })
  assert.equal(model.workspaces[0].name, 'spur')
  assert.equal(model.workspacesError, null)
  await w.deactivate()
})

test('a run read that ends while the refresh waits on another epic is not taken as read', async () => {
  const s: Record<string, any> = {}
  const a = await mount('epic', base('do the work'), s)
  const before = started(a.model)
  await a.w.deactivate()
  s.epics = { 'acme/web#98': { startedAt: '2026-12-06T00:00:00.000Z' } }
  const b = base('do the work')
  const web = JSON.parse(JSON.stringify(b['gh api graphql']).replaceAll('acme/app', 'acme/web').replaceAll('/issues/99', '/issues/98').replaceAll('"number":99', '"number":98'))
  let slow = 0
  const gh = async (args: string[]) => { if (!args.join(' ').includes('98')) return b['gh api graphql']; slow++; await wait(500); return web }
  const { w, model } = await mount('epic', { ...b, 'gh api graphql': gh, 'orca orchestration task-list': async () => { await wait(400); return tasks } }, s)
  assert.ok(slow > 0, 'the other epic was read')
  assert.equal(four(model).state, 'Unknown')
  await wait(1500)
  const later = (await w.request('epics.get', {})) as Model
  assert.equal(four(later).state, 'Running')
  assert.equal(started(later), before)
  await w.deactivate()
})

test('a failed ticket stays Failed while a later session there waits, which gets a card', async () => {
  const ps = fixture('orca-worktree-ps.json')
  ps.result.worktrees[1].agents[0].state = 'waiting'
  const dead = (id: string) => ({ dispatchId: id, taskId: 'task_1', liveness: 'dead', attention: [], terminal: null })
  const { w, model } = await mount('epic', {
    ...base(linked), 'orca worktree ps': on(ps, none('worktrees')),
    'orca orchestration task-list': { ok: true, result: { tasks: [{ ...tasks.result.tasks[0], status: 'failed', dispatch_id: 'd2' }] } },
    'orca orchestration worker-list': { ok: true, result: { workers: [dead('d1'), dead('d2')] } }
  })
  assert.equal(four(model).state, 'Failed')
  assert.deepEqual(model.workspaces.filter((x) => x.name === 'lane-one').map((x) => [x.shownIn, x.agent?.state]), [[null, 'Needs you']])
  await w.deactivate()
})
