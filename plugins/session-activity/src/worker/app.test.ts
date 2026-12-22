import { readFileSync } from 'node:fs'
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { Model } from '../model/types'
import { BACKOFF_MS, GITHUB_MS, MAX_BACKOFF_MS, MAX_POLL_MS, nextBackoff, nextDelay, promptFor, start, SWEEP_MS } from './app'
import { APPROVAL_SLACK_MS } from './build'
import { CliError } from './cli'
import { CONTRACT } from './contract-copy'
import { fakeCli, fixture, focusOn, SPIKE, SPIKE_PATH, terminalsWithout } from './fixtures'

const EPIC_URL = 'https://github.com/acme/app/issues/99'
const EPIC = 'acme/app#99'
const TICKET = 'acme/app#1'
const LANE = 'term_dde4f306-6374-44b0-b9cb-364188d9ae9d'
const COORDINATOR = 'term_3ffa7f47-a901-41d4-b024-931b3e2b03af'
/** A live coordinator answers its lanes' questions; the recorded question is the owner's once it is gone. */
const ORPHANED = (): Record<string, unknown> => ({ 'orca terminal list': terminalsWithout(COORDINATOR) })
const PANE = '9af2319b-237c-4ee8-a2f0-c76aa4f05283:c351512b-95f2-4eaf-97a9-4c9c2cfd2efc'
const NOW = 1796521135408 + 60_000
const OPEN_EPICS = 'gh api graphql -f query=query($owner: String!, $repo: String!) {'

/** The spike's recorded run, retitled as contract.md says: the epic link first, the task titled `#<n>`. */
function recorded(linked = true): Record<string, unknown> {
  const runs = fixture('orca-run-list-full.json')
  if (linked) runs.result.runs[0].objective = `${EPIC_URL} Handwritten epic`
  const tasks = fixture('orca-task-list-full.json')
  tasks.result.tasks[0].task_title = '#1 First ticket'
  return {
    'orca orchestration run-list': runs,
    'orca terminal list': fixture('orca-terminal-list.json'),
    'orca orchestration task-list': tasks,
    'orca orchestration worker-list': fixture('orca-worker-list-asking.json'),
    'orca orchestration inbox': fixture('orca-inbox.json'),
    'orca orchestration worker-show': fixture('orca-worker-show-full.json'),
    'orca orchestration reply': fixture('orca-reply.json'),
    'orca terminal switch': { ok: true, result: {} },
    [OPEN_EPICS]: { data: { repository: { issues: { nodes: [
      { number: 99, title: 'Handwritten epic', url: EPIC_URL, subIssuesSummary: { total: 4 } },
      { number: 5, title: 'A plain issue', url: 'https://github.com/acme/app/issues/5', subIssuesSummary: { total: 0 } }
    ] } } } },
    'gh repo view': { nameWithOwner: 'acme/app' },
    'gh api graphql': fixture('gh-epic-handwritten.json')
  }
}

const throws = (e: Error) => () => {
  throw e
}

async function mount(answers: Record<string, unknown> = recorded(), host: Parameters<typeof mockHost>[0] = {}, now = () => NOW, deps: { softMs?: number } = {}) {
  const cli = fakeCli(answers)
  let app: { stop(): void } | undefined
  const module = {
    default: (orca: Parameters<typeof start>[0]) => {
      app = start(orca, { cli, now, isHere: (path) => path.startsWith('/repo/') || path === SPIKE_PATH, ...deps })
    },
    deactivate: () => app?.stop()
  }
  const w = await mountWorker(module as never, { host: mockHost({ ...host, results: { ...focusOn(SPIKE, SPIKE_PATH), ...host.results } }), events: ['agent.status.changed', 'workspace.changed'] })
  return { w, cli, model: (await w.request('epics.get', {})) as Model }
}

/** The last model posted that `ok` accepts, waiting for a background sweep's refresh to post it. */
async function postedWhen(w: Awaited<ReturnType<typeof mount>>['w'], ok: (m: Model) => boolean): Promise<Model> {
  const last = () => w.posts.map((p) => p.payload as Model).filter((m) => m?.epics && ok(m)).at(-1)
  for (let i = 0; i < 300 && !last(); i++) await new Promise((r) => setTimeout(r, 10))
  assert.ok(last(), 'the model was posted')
  return last()!
}

const ticketOf = (m: Model, id = TICKET) => m.epics.find((e) => e.id === EPIC)!.tickets.find((t) => t.id === id)!

test('the poll backs off to 8 min while GitHub rate-limits, and returns to 30 s after', () => {
  assert.equal(GITHUB_MS, 30_000)
  assert.equal(nextDelay(GITHUB_MS, true), 60_000)
  assert.equal(nextDelay(MAX_POLL_MS, true), MAX_POLL_MS)
  assert.equal(nextDelay(MAX_POLL_MS, false), GITHUB_MS)
})

test('the prompt is the skill, the contract, the epic, the cap and the notes, in that order', () => {
  const p = promptFor(EPIC_URL, { skill: 'run-epic', cap: 2, notes: ' Merge #3 last. ' })
  assert.equal(p, `Load skill run-epic first.\n\n${CONTRACT.trim()}\n\nEpic: ${EPIC_URL}\n\nLane cap: 2\n\nNotes:\nMerge #3 last.`)
  assert.ok(!promptFor(EPIC_URL, { skill: null, cap: 3 }).includes('Load skill'))
})

test('epics.get: a run linked to the epic shows its asking lane as Needs you once its orchestrator is gone, and posts the model', async () => {
  const { w, model } = await mount({ ...recorded(), ...ORPHANED() })
  const epic = model.epics.find((e) => e.id === EPIC)!
  assert.equal(epic.startedBy, 'prompt')
  assert.equal(epic.hasOrchestrator, false)
  assert.equal(epic.readError, null)
  const t = ticketOf(model)
  assert.equal(t.state, 'Needs you')
  assert.equal(t.question?.replySupported, true)
  assert.deepEqual(t.profile, { agent: 'claude', model: 'claude-haiku-4-5', effort: 'low' })
  assert.equal(epic.counts.needsYou, 1)
  assert.equal(epic.counts.cap, 3)
  assert.deepEqual(w.posts.at(-1), { event: 'epics.changed', payload: model })
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.get: a GitHub error shows on the epic as a read error', async () => {
  const { w, model } = await mount({ ...recorded(), 'gh api graphql': throws(new CliError('rate_limited', 'API rate limit exceeded')) })
  assert.deepEqual(model.epics[0].readError, { source: 'github', message: 'API rate limit exceeded' })
  assert.deepEqual(model.epics[0].tickets, [])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a rate limit on the first read backs off; a status event does not read GitHub again', async () => {
  const { w, cli } = await mount({ ...recorded(), 'gh api graphql': throws(new CliError('rate_limited', 'API rate limit exceeded')) })
  const reads = () => cli.calls.filter((c) => c[2] === 'graphql').length
  const before = reads()
  await w.emit('agent.status.changed', { workspaceId: 'ws::/repo', paneKey: PANE, state: 'working', receivedAt: NOW })
  await w.request('epics.get', {})
  assert.equal(reads(), before)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.get: an Orca error shows on a stored epic, with GitHub still read', async () => {
  const epics = { [EPIC]: { startedAt: '2026-12-06T01:00:00.000Z', startedBy: 'start-epic', workspace: SPIKE } }
  const { w, model } = await mount({ ...recorded(), 'orca orchestration run-list': fixture('orca-reply-no-from.json') }, { storage: { epics } })
  const epic = model.epics[0]
  assert.equal(epic.id, EPIC)
  assert.equal(epic.readError?.source, 'orca')
  assert.equal(epic.tickets.length, 4)
  assert.equal(epic.startedBy, 'start-epic')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.get: a host storage error is logged and the worker still serves', async () => {
  const { w, model } = await mount(recorded(), { results: { 'storage.get': throws(hostError('storage_failed', 'disk')) } })
  assert.equal(model.epics.length, 1)
  assert.ok(w.logs.some((l) => l.includes('disk')))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.refresh reads GitHub again before its 30 s are up', async () => {
  const { w, cli } = await mount()
  const reads = () => cli.calls.filter((c) => c[2] === 'graphql').length
  const before = reads()
  await w.request('epics.refresh', {})
  assert.equal(reads(), before + 1)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

const workspace = {
  'workspace.readContext': { workspaceId: 'wt_1', branch: 'main', displayName: 'app', terminals: [] },
  'workspace.list': { workspaces: [{ id: 'wt_1', kind: 'worktree', name: 'app', path: '/repo/app', branch: 'main', hostId: 'local' }], truncated: false }
}

test('epics.open lists the open issues with sub-issues in the focused repo, and which run', async () => {
  const { w, cli } = await mount(recorded(), { results: workspace })
  assert.deepEqual(await w.request('epics.open', {}), { epics: [{ id: EPIC, title: 'Handwritten epic', ticketCount: 4 }], running: [EPIC], repo: 'acme/app' })
  assert.ok(cli.calls.some((c) => c[1] === 'repo'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.open marks a running epic in a repo named in another case', async () => {
  const { w } = await mount({ ...recorded(), 'gh repo view': { nameWithOwner: 'Acme/App' } }, { results: workspace })
  assert.deepEqual(await w.request('epics.open', {}), { epics: [{ id: EPIC, title: 'Handwritten epic', ticketCount: 4 }], running: [EPIC], repo: 'Acme/App' })
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.remove hides the epic whatever case its id is given in', async () => {
  const { w } = await mount(recorded())
  await w.request('epic.remove', { epicId: 'Acme/App#99' })
  const model = (await w.request('epics.get', {})) as Model
  assert.deepEqual(model.epics, [])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.remove also drops the epic from the status bar', async () => {
  const { w } = await mount(recorded())
  assert.equal((w.host.callsOf('statusBar.update').at(-1) as any).visible, true)
  await w.request('epic.remove', { epicId: EPIC })
  assert.equal((w.host.callsOf('statusBar.update').at(-1) as any).visible, false)
  await w.deactivate()
})

test('epics.open answers each source error', async () => {
  const none = await mount(recorded(), { results: { 'workspace.readContext': null } })
  assert.equal(((await none.w.request('epics.open', {})) as { error: string }).error, 'no_workspace')
  const host = await mount(recorded(), { results: { ...workspace, 'workspace.list': throws(hostError('unavailable', 'host down')) } })
  assert.deepEqual(await host.w.request('epics.open', {}), { error: 'failed', reason: 'host down' })
  const gh = await mount({ ...recorded(), 'gh repo view': throws(new CliError('not_found', 'CLI not found: gh')) }, { results: workspace })
  assert.deepEqual(await gh.w.request('epics.open', {}), { error: 'not_found', reason: 'CLI not found: gh' })
  for (const m of [none, host, gh]) {
    assert.deepEqual(m.w.refusals, [])
    await m.w.deactivate()
  }
})

const sshWorkspace = {
  'workspace.readContext': { workspaceId: 'wt_ssh', branch: 'main', displayName: 'app', terminals: [] },
  'workspace.list': { workspaces: [{ id: 'wt_ssh', kind: 'worktree', name: 'app', path: '/workspace/app', branch: 'main', hostId: 'ssh:devbox' }], truncated: false }
}
const onSsh = (projectId: string | null) => ({
  ...recorded(false),
  'orca worktree show': { ok: true, result: { worktree: { projectId } } },
  'gh repo view': throws(new CliError('failed', 'the folder is on another computer'))
})

test('epics.open reads the repo of a workspace on another computer from Orca, not from its folder', async () => {
  const { w, cli } = await mount(onSsh('github:acme/app'), { results: sshWorkspace })
  assert.deepEqual(await w.request('epics.open', {}), { epics: [{ id: EPIC, title: 'Handwritten epic', ticketCount: 4 }], running: [], repo: 'acme/app' })
  assert.deepEqual(cli.calls.find((c) => c[1] === 'worktree'), ['orca', 'worktree', 'show', '--worktree', 'id:wt_ssh', '--json'])
  assert.ok(!cli.calls.some((c) => c[1] === 'repo'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.open says a workspace on another computer is not a GitHub repo when Orca has no GitHub id for it', async () => {
  const { w } = await mount(onSsh('repo:x'), { results: sshWorkspace })
  assert.deepEqual(await w.request('epics.open', {}), { error: 'no_workspace', reason: 'The focused workspace is not a GitHub repo.' })
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.open asks Orca for the repo of a workspace with no recorded host whose folder is not on this computer', async () => {
  const results = {
    'workspace.readContext': { workspaceId: 'wt_ssh', branch: 'main', displayName: 'app', terminals: [] },
    'workspace.list': { workspaces: [{ id: 'wt_ssh', kind: 'worktree', name: 'app', path: '/workspace/app', branch: 'main', hostId: null }], truncated: false }
  }
  const { w, cli } = await mount(onSsh('github:acme/app'), { results })
  assert.equal(((await w.request('epics.open', {})) as { repo: string }).repo, 'acme/app')
  assert.ok(!cli.calls.some((c) => c[1] === 'repo'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.open reads the folder with gh for a workspace with no recorded host whose folder is here', async () => {
  const results = { ...workspace, 'workspace.list': { workspaces: [{ ...workspace['workspace.list'].workspaces[0], hostId: null }], truncated: false } }
  const { w, cli } = await mount(recorded(), { results })
  assert.equal(((await w.request('epics.open', {})) as { repo: string }).repo, 'acme/app')
  assert.ok(cli.calls.some((c) => c[1] === 'repo'))
  assert.ok(!cli.calls.some((c) => c[1] === 'worktree' && c[2] === 'show'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.open passes an identity: workspace id to Orca as its own selector', async () => {
  const id = 'identity:ssh:devbox/acme/app/main'
  const results = {
    'workspace.readContext': { workspaceId: id, branch: 'main', displayName: 'app', terminals: [] },
    'workspace.list': { workspaces: [{ id, kind: 'worktree', name: 'app', path: '/workspace/app', branch: 'main', hostId: 'ssh:devbox' }], truncated: false }
  }
  const { w, cli } = await mount(onSsh('github:acme/app'), { results })
  assert.equal(((await w.request('epics.open', {})) as { repo: string }).repo, 'acme/app')
  assert.deepEqual(cli.calls.find((c) => c[1] === 'worktree'), ['orca', 'worktree', 'show', '--worktree', id, '--json'])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

/** A new devcontainer worktree: the context names it `identity:`, and the list row matches only by branch and name. */
const NEW_ID = 'identity:ssh:devbox/acme/app/feature'
const newWorkspace = (launch: unknown = { terminalId: 'term_new' }) => ({
  'workspace.readContext': { workspaceId: NEW_ID, branch: 'feature', displayName: 'app', terminals: [] },
  'workspace.list': { workspaces: [{ id: 'wt_new', kind: 'worktree', name: 'app', path: '/workspace/app-feature', branch: 'feature', hostId: 'ssh:devbox' }], truncated: false },
  'agent.launch': launch
})

test('epic.start launches with the list row id when the row matched only by branch and name', async () => {
  const { w } = await mount(onSsh('github:acme/app'), { results: newWorkspace() })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { started: true })
  assert.deepEqual(w.host.callsOf('agent.launch').map((p) => (p as { workspaceId: string }).workspaceId), ['wt_new'])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start tries the other workspace id once when Orca refuses the first, and logs the one that failed', async () => {
  const launch = (p: { workspaceId: string }) => {
    if (p.workspaceId === 'wt_new') throw hostError('invalid_params', 'no workspace has this id')
    return { terminalId: 'term_new' }
  }
  const { w } = await mount(onSsh('github:acme/app'), { results: newWorkspace(launch) })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { started: true })
  assert.deepEqual(w.host.callsOf('agent.launch').map((p) => (p as { workspaceId: string }).workspaceId), ['wt_new', NEW_ID])
  assert.ok(w.logs.some((l) => l.includes('wt_new') && l.includes('no workspace has this id')))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start shows the second launch\'s reason when the other id also fails', async () => {
  const launch = (p: { workspaceId: string }) => {
    throw hostError('action_failed', p.workspaceId === 'wt_new' ? 'no workspace has this id' : 'the terminal could not start')
  }
  const { w } = await mount(onSsh('github:acme/app'), { results: newWorkspace(launch) })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { error: 'launch_failed', reason: 'the terminal could not start' })
  assert.equal(w.host.callsOf('agent.launch').length, 2)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start never retries a launch that may have started, such as a timeout', async () => {
  const { w } = await mount(onSsh('github:acme/app'), { results: newWorkspace(throws(hostError('timeout', 'agent.launch timed out'))) })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { error: 'launch_failed', reason: 'agent.launch timed out' })
  assert.equal(w.host.callsOf('agent.launch').length, 1)
  assert.ok(w.logs.some((l) => l.includes('wt_new')))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start does not take a same-named row on another host for the workspace', async () => {
  const results = newWorkspace()
  results['workspace.list'].workspaces[0].hostId = 'local'
  const { w } = await mount(onSsh('github:acme/app'), { results })
  await w.request('epic.start', { epicId: EPIC_URL })
  assert.deepEqual(w.host.callsOf('agent.launch').map((p) => (p as { workspaceId: string }).workspaceId), [NEW_ID])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start ties a row matched by branch and name to the host an identity:wt2: id names, and never to another host', async () => {
  const id = 'identity:wt2:ssh:devbox:3a4b5c6d-7e8f-4a0b-9c1d-2e3f4a5b6c7d'
  const results = { ...newWorkspace(), 'workspace.readContext': { workspaceId: id, branch: 'feature', displayName: 'app', terminals: [] } }
  const same = await mount(onSsh('github:acme/app'), { results })
  await same.w.request('epic.start', { epicId: EPIC_URL })
  assert.deepEqual(same.w.host.callsOf('agent.launch').map((p) => (p as { workspaceId: string }).workspaceId), ['wt_new'])
  await same.w.deactivate()
  results['workspace.list'] = { ...results['workspace.list'], workspaces: [{ ...results['workspace.list'].workspaces[0], hostId: 'local' }] }
  const other = await mount(onSsh('github:acme/app'), { results })
  await other.w.request('epic.start', { epicId: EPIC_URL })
  assert.deepEqual(other.w.host.callsOf('agent.launch').map((p) => (p as { workspaceId: string }).workspaceId), [id])
  assert.deepEqual(other.w.refusals, [])
  await other.w.deactivate()
})

test('epic.start launches with the context id when a row matched by branch and name cannot be tied to its host', async () => {
  const results = { ...newWorkspace(), 'workspace.readContext': { workspaceId: 'wt_ctx', branch: 'feature', displayName: 'app', terminals: [] } }
  const { w } = await mount(onSsh('github:acme/app'), { results })
  await w.request('epic.start', { epicId: EPIC_URL })
  assert.deepEqual(w.host.callsOf('agent.launch').map((p) => (p as { workspaceId: string }).workspaceId), ['wt_ctx'])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start with one workspace id does not retry, and keeps Orca\'s reason', async () => {
  const { w } = await mount(onSsh('github:acme/app'), { results: { ...sshWorkspace, 'agent.launch': throws(hostError('invalid_params', 'no workspace has this id')) } })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { error: 'launch_failed', reason: 'no workspace has this id' })
  assert.equal(w.host.callsOf('agent.launch').length, 1)
  assert.ok(w.logs.some((l) => l.includes('wt_ssh')))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

/** The devcontainer's main worktree: its Orca knows it but records no project. */
const mainWorktree = (repo: unknown = { nameWithOwner: 'acme/app' }) => ({ ...inDevcontainer(null), 'gh repo view': repo })

test('epics.open asks gh in the workspace\'s environment for the repo when Orca records no project', async () => {
  const { w, cli } = await mount(mainWorktree(), { results: sshWorkspace })
  assert.equal(((await w.request('epics.open', {})) as { repo: string }).repo, 'acme/app')
  const view = cli.calls.findIndex((c) => c[0] === 'gh' && c[1] === 'repo')
  assert.equal(cli.via[view], 'env_dev')
  assert.equal(cli.cwds[view], '/workspace/app')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.open asks gh too when Orca\'s project is not a GitHub one, and says not a GitHub repo when gh fails', async () => {
  const other = await mount({ ...inDevcontainer('repo:x'), 'gh repo view': { nameWithOwner: 'acme/app' } }, { results: sshWorkspace })
  assert.equal(((await other.w.request('epics.open', {})) as { repo: string }).repo, 'acme/app')
  const none = await mount(mainWorktree(throws(new CliError('failed', 'not a git repository'))), { results: sshWorkspace })
  assert.deepEqual(await none.w.request('epics.open', {}), { error: 'no_workspace', reason: 'The focused workspace is not a GitHub repo.' })
  for (const m of [other, none]) {
    assert.deepEqual(m.w.refusals, [])
    await m.w.deactivate()
  }
})

test('epics.open says not a GitHub repo when this computer\'s Orca has the worktree with no project, without asking gh', async () => {
  const { w, cli } = await mount({ ...onSsh(null), 'gh repo view': { nameWithOwner: 'acme/app' } }, { results: sshWorkspace })
  assert.deepEqual(await w.request('epics.open', {}), { error: 'no_workspace', reason: 'The focused workspace is not a GitHub repo.' })
  assert.ok(!cli.calls.some((c) => c[0] === 'gh'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start in a worktree with no Orca project checks its repo with gh in that environment', async () => {
  const { w, cli } = await mount({ ...mainWorktree(), 'orca orchestration run-list': { ok: true, result: { runs: [] } } }, { results: { ...sshWorkspace, 'agent.launch': { terminalId: 'term_new' } } })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { started: true })
  const view = cli.calls.findIndex((c) => c[0] === 'gh' && c[1] === 'repo')
  assert.equal(cli.via[view], 'env_dev')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epics.open on another computer with no orca CLI is a load failure, not a missing gh', async () => {
  const answers = { ...onSsh('github:acme/app'), 'orca worktree show': throws(new CliError('not_found', 'CLI not found: tried orca')) }
  const { w } = await mount(answers, { results: sshWorkspace })
  assert.deepEqual(await w.request('epics.open', {}), { error: 'failed', reason: 'CLI not found: tried orca' })
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start launches in a workspace on another computer without reading its folder', async () => {
  const { w, cli } = await mount(onSsh('github:acme/app'), { results: { ...sshWorkspace, 'agent.launch': { terminalId: 'term_new' } } })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { started: true })
  assert.equal((w.host.calls.find((c) => c.method === 'agent.launch')?.params as { workspaceId: string }).workspaceId, 'wt_ssh')
  assert.ok(!cli.calls.some((c) => c[1] === 'repo'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start on another computer keeps the reason when Orca fails', async () => {
  const answers = { ...onSsh('github:acme/app'), 'orca worktree show': { ok: false, error: { message: 'unknown worktree' } } }
  const { w, cli } = await mount(answers, { results: { ...sshWorkspace, 'agent.launch': { terminalId: 'term_new' } } })
  const before = cli.calls.length
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { error: 'no_workspace', reason: 'unknown worktree' })
  assert.ok(!cli.calls.slice(before).some((c) => c[0] === 'gh'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

/** The devcontainer's Orca knows the workspace; the Mac's own Orca and an offline environment do not. */
const inDevcontainer = (projectId: string | null) => ({
  ...recorded(),
  'gh repo view': throws(new CliError('failed', 'the folder is on another computer')),
  'orca worktree show': (args: string[]) => {
    const env = args[args.indexOf('--environment') + 1]
    if (!args.includes('--environment')) return { ok: false, error: { code: 'selector_not_found', message: 'selector_not_found' } }
    if (env === 'env_off') return new Promise(() => {})
    return env === 'env_dev' ? { ok: true, result: { worktree: { projectId } } } : { ok: false, error: { message: 'selector_not_found' } }
  },
  'orca environment list': { ok: true, result: { environments: [{ id: 'env_off', name: 'laptop' }, { id: 'env_other', name: 'other' }, { id: 'env_dev', name: 'contexory.devpod' }] } }
})

test('epics.open finds a workspace that only a saved Orca environment knows, past an offline one', async () => {
  const { w, cli } = await mount(inDevcontainer('github:acme/app'), { results: sshWorkspace })
  assert.equal(((await w.request('epics.open', {})) as { repo: string }).repo, 'acme/app')
  assert.ok(cli.calls.some((c) => c.join(' ') === 'orca worktree show --worktree id:wt_ssh --environment env_dev --json'))
  assert.ok(!cli.calls.some((c) => c[1] === 'environment' && c.includes('--environment')))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

const envOf = (args: string[]) => (args.includes('--environment') ? args[args.indexOf('--environment') + 1] : null)
/** The epic's run lives in `home`, its lane's terminal in that runtime's `/workspace/app` (the SSH workspace's folder); every other runtime has no runs. */
const runIn = (home: string | null) => {
  const answers: Record<string, unknown> = { ...inDevcontainer('github:acme/app'), ...ORPHANED() }
  const runs = answers['orca orchestration run-list']
  // The orchestrator is gone (its lane's question is the owner's); the lane's terminal is in the SSH workspace.
  const terminals = terminalsWithout(COORDINATOR)
  for (const t of terminals.result.terminals) Object.assign(t, { worktreeId: 'repo1::/workspace/app', worktreePath: '/workspace/app' })
  return {
    ...answers,
    'orca orchestration run-list': (args: string[]) => (envOf(args) === home ? runs : { ok: true, result: { runs: [] } }),
    'orca terminal list': terminals
  }
}

test('the panel reads a devcontainer run, and replies and opens its sessions in that environment', async () => {
  const { w, cli } = await mount(runIn('env_dev'), { results: sshWorkspace })
  await w.request('epics.open', {})
  const model = (await w.request('epics.refresh', {})) as Model
  const ticket = ticketOf(model)
  assert.equal(ticket.state, 'Needs you')
  assert.deepEqual(await w.request('reply.send', { ticketId: TICKET, text: 'Use the v2 API.' }), { sent: true })
  assert.deepEqual(await w.request('session.open', { kind: 'lane', ticketId: TICKET }), { opened: true })
  for (const verb of ['reply', 'task-list', 'worker-list', 'inbox']) assert.equal(envOf(cli.calls.find((c) => c[2] === verb)!), 'env_dev', verb)
  assert.equal(envOf(cli.calls.find((c) => c[2] === 'switch')!), 'env_dev')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a run on this computer is read here but not shown while a devcontainer workspace with the same folder has the focus', async () => {
  const { w, cli } = await mount(runIn(null), { results: sshWorkspace })
  await w.request('epics.open', {})
  const model = (await w.request('epics.refresh', {})) as Model
  assert.deepEqual(model.epics, [])
  assert.ok(cli.calls.some((c) => c[2] === 'run-list' && envOf(c) === 'env_dev'))
  assert.equal(envOf(cli.calls.find((c) => c[2] === 'task-list')!), null)
  assert.equal((w.host.callsOf('statusBar.update').at(-1) as { visible: boolean }).visible, true)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a devcontainer that stops answering keeps its run and shows its error, poll after poll', async () => {
  let down = false
  const answers = runIn('env_dev')
  const up = answers['orca orchestration run-list']
  const { w } = await mount(
    { ...answers, 'orca orchestration run-list': (args: string[]) => (down && envOf(args) === 'env_dev' ? { ok: false, error: { message: 'connection lost' } } : up(args)) },
    { results: sshWorkspace }
  )
  await w.request('epics.open', {})
  await w.request('epics.refresh', {})
  down = true
  await w.request('epics.refresh', {})
  const model = (await w.request('epics.refresh', {})) as Model
  const epic = model.epics.find((e) => e.id === EPIC)!
  assert.equal(epic.hasOrchestrator, false)
  assert.equal(ticketOf(model).state, 'Needs you')
  assert.deepEqual(epic.readError, { source: 'orca', message: 'connection lost' })
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

const ghVia = (cli: { calls: string[][]; via: (string | null)[] }) => cli.calls.flatMap((c, i) => (c[0] === 'gh' ? [cli.via[i]] : []))

test('every GitHub read for a devcontainer run goes through that environment', async () => {
  const { w, cli } = await mount(runIn('env_dev'), { results: sshWorkspace })
  assert.equal(((await w.request('epics.open', {})) as { repo: string }).repo, 'acme/app')
  await w.request('epics.refresh', {})
  const open = cli.calls.findIndex((c) => c.join(' ').startsWith(OPEN_EPICS))
  assert.equal(cli.via[open], 'env_dev')
  assert.deepEqual([...new Set(ghVia(cli))], ['env_dev'])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a workspace on this computer runs every GitHub read here', async () => {
  const { w, cli } = await mount(recorded(), { results: { ...workspace, 'agent.launch': { terminalId: 'term_new' } } })
  assert.equal(((await w.request('epics.open', {})) as { repo: string }).repo, 'acme/app')
  await w.request('epic.start', { epicId: EPIC_URL })
  await w.request('epics.refresh', {})
  assert.ok(cli.calls.some((c) => c.join(' ').startsWith(OPEN_EPICS)))
  assert.deepEqual([...new Set(ghVia(cli))], [null])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('an epic started in a devcontainer reads GitHub there, also when it has no run yet', async () => {
  const { w, cli } = await mount(runIn('nowhere'), { results: { ...sshWorkspace, 'agent.launch': { terminalId: 'term_new' } } })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { started: true })
  await w.request('epics.refresh', {})
  assert.deepEqual([...new Set(ghVia(cli))], ['env_dev'])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('the worker looks up a workspace once, and waits a poll before it looks again for one no Orca knows', async () => {
  const found = await mount(inDevcontainer('github:acme/app'), { results: sshWorkspace })
  await found.w.request('epics.refresh', {})
  await found.w.request('epics.open', {})
  assert.equal(found.cli.calls.filter((c) => c[1] === 'environment').length, 1)
  await found.w.deactivate()
  const lost = await mount({ ...inDevcontainer('github:acme/app'), 'orca environment list': { ok: true, result: { environments: [] } } }, { results: sshWorkspace })
  await lost.w.request('epics.refresh', {})
  await lost.w.request('epics.refresh', {})
  assert.equal(lost.cli.calls.filter((c) => c[1] === 'environment').length, 1)
  assert.deepEqual(lost.w.refusals, [])
  await lost.w.deactivate()
})

test('epic.start launches Claude with the contract prompt in the focused workspace and records the epic', async () => {
  const settings = { laneCap: 2, orchestratorSkill: 'run-epic' }
  const { w } = await mount(recorded(false), { results: { ...workspace, 'agent.launch': { terminalId: 'term_new' } }, settings })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL, notes: 'Merge #3 last.' }), { started: true })
  const launch = w.host.calls.find((c) => c.method === 'agent.launch')
  assert.deepEqual(launch?.params, { workspaceId: 'wt_1', agent: 'claude', prompt: promptFor(EPIC_URL, { skill: 'run-epic', cap: 2, notes: 'Merge #3 last.' }) })
  const stored = (w.host.data().storage as { epics: Record<string, { startedBy: string; workspace: string }> }).epics
  assert.equal(stored[EPIC].startedBy, 'start-epic')
  assert.equal(stored[EPIC].workspace, 'wt_1', 'the start records the workspace it was made from, which owns the epic')
  const model = (await w.request('epics.get', {})) as Model
  assert.equal(model.epics[0].id, EPIC)
  assert.equal(model.epics[0].counts.cap, 2)
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { error: 'already_running', reason: `${EPIC} was started a moment ago.` })
  assert.equal(w.host.calls.filter((c) => c.method === 'agent.launch').length, 1, 'a second start before the run shows does not launch again')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start: two starts at once launch one orchestrator', async () => {
  const { w } = await mount(recorded(false), { results: { ...workspace, 'agent.launch': { terminalId: 'term_new' } } })
  const outs = await Promise.all([w.request('epic.start', { epicId: EPIC_URL }), w.request('epic.start', { epicId: EPIC })])
  assert.deepEqual(outs.map((o) => ('error' in (o as object) ? (o as { error: string }).error : 'started')).sort(), ['already_running', 'started'])
  assert.equal(w.host.calls.filter((c) => c.method === 'agent.launch').length, 1)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start restarts a stopped epic once, until the new run shows', async () => {
  const answers = recorded(true)
  ;(answers['orca orchestration run-list'] as { result: { runs: { coordinator_handle: string }[] } }).result.runs[0].coordinator_handle = 'term_gone'
  const { w } = await mount(answers, { results: { ...workspace, 'agent.launch': { terminalId: 'term_new' } } })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC }), { started: true })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC }), { error: 'already_running', reason: `${EPIC} was started a moment ago.` })
  assert.equal(w.host.calls.filter((c) => c.method === 'agent.launch').length, 1, 'the old run does not end the grace')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start after epic.remove shows the epic without the removed run', async () => {
  const { w } = await mount(recorded(), { results: { ...workspace, 'agent.launch': { terminalId: 'term_new' } } })
  await w.request('epic.remove', { epicId: EPIC })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC }), { started: true })
  const stored = (w.host.data().storage as { epics: Record<string, { removed?: string; startedAt?: string }> }).epics[EPIC]
  assert.equal(stored.removed, new Date(NOW).toISOString())
  assert.equal(stored.startedAt, new Date(NOW).toISOString())
  const model = (await w.request('epics.get', {})) as Model
  assert.equal(model.epics[0].id, EPIC)
  assert.equal(model.epics[0].hasOrchestrator, false, 'the removed run stays hidden')
  assert.notEqual(ticketOf(model).state, 'Needs you')
  assert.deepEqual(model.activity.filter((a) => a.at < stored.removed!), [], 'the removed run\'s events stay hidden')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start ends its grace once a run created after the start shows', async () => {
  const answers = recorded(true)
  ;(answers['orca orchestration run-list'] as { result: { runs: { coordinator_handle: string }[] } }).result.runs[0].coordinator_handle = 'term_gone'
  const epics = { [EPIC]: { startedAt: '2026-12-06T01:35:00.000Z', startedBy: 'start-epic' } }
  const { w } = await mount(answers, { results: { ...workspace, 'agent.launch': { terminalId: 'term_new' } }, storage: { epics } })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC }), { started: true }, 'the run at 01:35:46 is newer than the start, and it stopped')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a run linked in another case lands on the same epic', async () => {
  const answers = recorded(true)
  ;(answers['orca orchestration run-list'] as { result: { runs: { objective: string }[] } }).result.runs[0].objective = 'https://github.com/Acme/App/issues/99 Handwritten epic'
  const { w, model } = await mount(answers, { storage: { epics: { [EPIC]: { startedAt: '2026-12-06T01:30:00.000Z', startedBy: 'start-epic' } } } })
  assert.deepEqual(model.epics.map((e) => e.id), [EPIC])
  assert.equal(model.epics[0].hasOrchestrator, true)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start matches the repo whatever its case', async () => {
  const { w } = await mount({ ...recorded(false), 'gh repo view': { nameWithOwner: 'Acme/App' } }, { results: { ...workspace, 'agent.launch': { terminalId: 'term_new' } } })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { started: true })
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start refuses when the focused workspace is another repo', async () => {
  const { w } = await mount({ ...recorded(false), 'gh repo view': { nameWithOwner: 'acme/other' } }, { results: { ...workspace, 'agent.launch': { terminalId: 'term_new' } } })
  assert.deepEqual(await w.request('epic.start', { epicId: EPIC_URL }), { error: 'no_workspace', reason: 'The focused workspace is acme/other. Open a workspace of acme/app first.' })
  assert.equal(w.host.calls.filter((c) => c.method === 'agent.launch').length, 0)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('epic.start answers each refusal and source error', async () => {
  const cases: [string, Record<string, unknown>, Record<string, unknown>, string][] = [
    ['nope', recorded(false), workspace, 'invalid_epic'],
    [EPIC_URL, { ...recorded(false), 'gh api graphql': throws(new CliError('failed', 'Could not resolve to an Issue')) }, workspace, 'invalid_epic'],
    [EPIC_URL, recorded(true), workspace, 'already_running'],
    [EPIC_URL, recorded(false), { 'workspace.readContext': null }, 'no_workspace'],
    [EPIC_URL, { ...recorded(false), 'gh repo view': throws(new CliError('rate_limited', 'API rate limit exceeded')) }, workspace, 'rate_limited'],
    [EPIC_URL, recorded(false), { ...workspace, 'agent.launch': throws(hostError('launch_failed', 'no agent')) }, 'launch_failed']
  ]
  for (const [epicId, answers, results, error] of cases) {
    const { w } = await mount(answers, { results })
    const out = (await w.request('epic.start', { epicId })) as { error: string; reason: string }
    assert.equal(out.error, error, epicId)
    assert.ok(out.reason)
    assert.deepEqual(w.refusals, [])
    await w.deactivate()
  }
})

test('epic.remove hides the epic until a newer run starts, and stops reading its run', async () => {
  const { w, cli } = await mount()
  assert.deepEqual(await w.request('epic.remove', { epicId: EPIC }), { removed: true })
  assert.deepEqual(((await w.request('epics.get', {})) as Model).epics, [])
  const stored = (w.host.data().storage as { epics: Record<string, { removed?: string }> }).epics
  assert.deepEqual(stored[EPIC], { removed: new Date(NOW).toISOString() }, 'a later run shows its own start, not this one')
  const lanes = () => cli.calls.filter((c) => c[2] === 'task-list').length
  const before = lanes()
  await w.request('epics.refresh', {})
  assert.equal(lanes(), before, 'the removed run is not read')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test("an epic lane's open approval is Needs you while its agent waits on it, and clears once the agent works again", async () => {
  const inbox = fixture('orca-inbox.json')
  inbox.result.messages = inbox.result.messages.filter((m: { subject: string }) => m.subject === 'Worker is waiting for permission')
  const worker = fixture('orca-worker-list-asking.json')
  worker.result.workers[0].attention = []
  let state = 'waiting'
  let updatedAt = 1796520964531
  const answers = {
    ...recorded(),
    'orca orchestration inbox': inbox,
    'orca orchestration worker-list': worker,
    'orca agent list': () => ({ ok: true, result: { agents: [{ paneKey: PANE, state, updatedAt }] } })
  }
  const { w, model } = await mount(answers)
  assert.equal(ticketOf(model).state, 'Needs you')
  state = 'working'
  assert.notEqual(ticketOf((await w.request('epics.refresh', {})) as Model).state, 'Needs you')
  state = 'waiting'
  updatedAt = 1796520964000 + APPROVAL_SLACK_MS + 1
  assert.notEqual(ticketOf((await w.request('epics.refresh', {})) as Model).state, 'Needs you', 'a later wait than the one the approval raised')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('reply.send answers the lane question as the coordinator', async () => {
  const { w, cli } = await mount({ ...recorded(), ...ORPHANED() })
  assert.deepEqual(await w.request('reply.send', { ticketId: TICKET, text: 'yes' }), { sent: true })
  assert.deepEqual(cli.calls.find((c) => c[2] === 'reply'), ['orca', 'orchestration', 'reply', '--id', 'msg_9f6afae3772d', '--body', 'yes', '--from', COORDINATOR, '--json'])
  assert.deepEqual(await w.request('reply.send', { ticketId: 'Acme/App#1', text: 'yes' }), { sent: true }, 'a ticket id in another case')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('reply.send refuses an empty reply or no question, and answers an Orca error', async () => {
  const { w } = await mount({ ...recorded(), ...ORPHANED(), 'orca orchestration reply': fixture('orca-reply-no-from.json') })
  assert.equal(((await w.request('reply.send', { ticketId: TICKET, text: '  ' })) as { sent: boolean }).sent, false)
  assert.equal(((await w.request('reply.send', { ticketId: 'acme/app#2', text: 'yes' })) as { sent: boolean }).sent, false)
  const out = (await w.request('reply.send', { ticketId: TICKET, text: 'yes' })) as { sent: false; reason: string }
  assert.equal(out.sent, false)
  assert.ok(out.reason.length > 0)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('session.open switches to the lane or the orchestrator terminal', async () => {
  const { w, cli } = await mount()
  assert.deepEqual(await w.request('session.open', { kind: 'lane', ticketId: TICKET }), { opened: true })
  assert.deepEqual(await w.request('session.open', { kind: 'orchestrator', epicId: EPIC }), { opened: true })
  assert.deepEqual(await w.request('session.open', { kind: 'lane', ticketId: 'Acme/App#1' }), { opened: true })
  assert.deepEqual(await w.request('session.open', { kind: 'orchestrator', epicId: 'Acme/App#99' }), { opened: true })
  const switched = cli.calls.filter((c) => c[2] === 'switch').map((c) => c[4])
  assert.deepEqual(switched, [LANE, COORDINATOR, LANE, COORDINATOR], 'ids in another case open the same sessions')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('session.open resumes the lane by its session when the switch fails, and answers a host error', async () => {
  const failed = { ...recorded(), 'orca terminal switch': { ok: false, error: { message: 'terminal gone' } } }
  const { w } = await mount(failed, { results: { 'agent.resume': { terminalId: 'term_r', started: true } } })
  assert.deepEqual(await w.request('session.open', { kind: 'lane', ticketId: TICKET }), { opened: false, reason: 'terminal gone' })
  await w.emit('agent.status.changed', { workspaceId: 'ws::/repo', workspaceListId: 'wt_1', paneKey: PANE, state: 'waiting', receivedAt: NOW, sessionId: 'sess_1' })
  assert.deepEqual(await w.request('session.open', { kind: 'lane', ticketId: TICKET }), { opened: true })
  assert.deepEqual(w.host.calls.find((c) => c.method === 'agent.resume')?.params, { workspaceId: 'wt_1', agent: 'claude', sessionId: 'sess_1' })
  assert.deepEqual(await w.request('session.open', { kind: 'orchestrator', epicId: 'acme/app#7' }), { opened: false, reason: 'This epic has no orchestrator session.' })
  assert.deepEqual(w.refusals, [])
  await w.deactivate()

  const broken = await mount(failed, { results: { 'agent.resume': throws(hostError('not_found', 'no such session')) }, storage: { sessions: { [PANE]: { sessionId: 'sess_1', workspaceId: 'wt_1' } } } })
  assert.deepEqual(await broken.w.request('session.open', { kind: 'lane', ticketId: TICKET }), { opened: false, reason: 'no such session' })
  assert.deepEqual(broken.w.refusals, [])
  await broken.w.deactivate()
})

test('settings.skill is the orchestrator skill setting, run-epic when unset, or null when blank', async () => {
  const set = await mount(recorded(), { settings: { orchestratorSkill: 'my-runner' } })
  assert.deepEqual(await set.w.request('settings.skill', {}), { skill: 'my-runner' })
  const unset = await mount(recorded())
  assert.deepEqual(await unset.w.request('settings.skill', {}), { skill: 'run-epic' })
  const blank = await mount(recorded(), { settings: { orchestratorSkill: '' } })
  assert.deepEqual(await blank.w.request('settings.skill', {}), { skill: null })
  for (const m of [set, unset, blank]) {
    assert.deepEqual(m.w.refusals, [])
    await m.w.deactivate()
  }
})

test('the poll sets the status-bar item and notifies the asking lane, and the item presses to the sidebar toggle', async () => {
  const { w } = await mount({ ...recorded(), ...ORPHANED() })
  const calls = w.host.callsOf('statusBar.update')
  assert.ok(calls.length >= 1, 'the first poll sets the item')
  assert.equal((calls.at(-1) as any).id, 'session-activity')
  assert.deepEqual(w.host.refusals, [])
  assert.equal(w.host.callsOf('notifications.show').length, 1)
  const manifest = JSON.parse(readFileSync(new URL('../../orca-plugin.json', import.meta.url), 'utf8'))
  assert.equal(manifest.contributes.statusBarItems[0].command, 'toggle-sidebar')
  assert.equal(manifest.contributes.commands.find((c: any) => c.id === 'toggle-sidebar').action, 'sidebar.right.toggle')
})

test('the Start palette command opens the right sidebar and toasts where to pick', async () => {
  const { w } = await mount(recorded(), { results: { ...workspace, 'commands.run': { ran: true }, 'notifications.show': { delivered: true } } })
  await w.command('start-epic')
  const calls = w.host.calls.filter((c) => c.method === 'commands.run' || (c.method === 'notifications.show' && (c.params as { title: string }).title === 'Orca'))
  assert.deepEqual(calls.map((c) => [c.method, c.params]), [
    ['commands.run', { action: 'sidebar.right.toggle' }],
    ['notifications.show', { title: 'Orca', body: 'Session Activity: press Start in the Session Activity tab.' }]
  ])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

/** `mount` focuses SPIKE, so a worktree row with its id is the focused workspace. */
const FOCUSED = { id: SPIKE }

/** No Orca run at all: the epic shows only because a worktree links its issue. */
const linkedOnly = (worktree: Record<string, unknown> = { ...FOCUSED, path: '/w/epic', projectId: 'github:acme/app', linkedIssue: 99 }, extra: Record<string, unknown> = {}) => ({
  ...recorded(),
  'orca orchestration run-list': { ok: true, result: { runs: [] } },
  'orca worktree list': { ok: true, result: { worktrees: [worktree] } },
  ...extra
})

test('a worktree linked to an epic shows that epic with no run, read from GitHub', async () => {
  const { w, model } = await mount(linkedOnly())
  const epic = model.epics.find((e) => e.id === EPIC)!
  assert.equal(epic.tickets.length, 4)
  assert.equal(epic.hasOrchestrator, false)
  assert.equal(epic.startedBy, null)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a worktree linked to a plain issue adds no epic', async () => {
  const plain = { data: { repository: { issue: { ...fixture('gh-epic-handwritten.json').data.repository.issue, subIssues: { nodes: [] } } } } }
  const { w, model } = await mount(linkedOnly(undefined, { 'gh api graphql': plain }))
  assert.deepEqual(model.epics, [])
  await w.deactivate()
})

test('Remove hides a linked epic for good', async () => {
  const { w } = await mount(linkedOnly())
  await w.request('epic.remove', { epicId: EPIC })
  await w.request('epics.refresh', {})
  assert.deepEqual(((await w.request('epics.get', {})) as Model).epics, [])
  await w.deactivate()
})

test('a linked worktree with no Orca project gets its repo from gh in its folder', async () => {
  const { w, cli, model } = await mount(linkedOnly({ ...FOCUSED, path: '/w/main', projectId: null, linkedIssue: 99 }))
  assert.ok(model.epics.some((e) => e.id === EPIC))
  assert.equal(cli.cwds[cli.calls.findIndex((c) => c[1] === 'repo')], '/w/main')
  await w.deactivate()
})

test('a link in a saved environment reads its repo and epic through that environment', async () => {
  const answers = linkedOnly(undefined, {
    'orca worktree list': (args: string[]) => ({ ok: true, result: { worktrees: envOf(args) === 'env_dev' ? [{ ...FOCUSED, path: '/w/epic', projectId: null, linkedIssue: 99 }] : [] } })
  })
  const { w, cli } = await mount(answers, { storage: { environments: ['env_dev'] } })
  await postedWhen(w, (m) => m.epics.some((e) => e.id === EPIC))
  const gh = cli.calls.map((c, i) => [c, cli.via[i]] as const).filter(([c]) => c[0] === 'gh')
  assert.ok(gh.length > 0)
  assert.ok(gh.every(([, env]) => env === 'env_dev'))
  await w.deactivate()
})

test('a failed worktree list is logged and the panel still serves', async () => {
  const { w, model } = await mount(linkedOnly(undefined, { 'orca worktree list': throws(new CliError('failed', 'list broke')) }))
  assert.deepEqual(model.epics, [])
  assert.ok(w.logs.some((l) => l.includes('list broke')))
  await w.deactivate()
})

test('a linked issue that was not an epic is checked again on a refresh, and shows once it has sub-issues', async () => {
  const plain = { data: { repository: { issue: { ...fixture('gh-epic-handwritten.json').data.repository.issue, subIssues: { nodes: [] } } } } }
  const answers: Record<string, unknown> = linkedOnly(undefined, { 'gh api graphql': plain })
  const { w } = await mount(answers)
  answers['gh api graphql'] = fixture('gh-epic-handwritten.json')
  await w.request('epics.refresh', {})
  assert.ok(((await w.request('epics.get', {})) as Model).epics.some((e) => e.id === EPIC))
  await w.deactivate()
})

test('a rate-limited epic check backs off: a status event does not ask GitHub again, and the failure is logged', async () => {
  const { w, cli } = await mount(linkedOnly(undefined, { 'gh api graphql': throws(new CliError('rate_limited', 'API rate limit exceeded')) }))
  const reads = () => cli.calls.filter((c) => c[2] === 'graphql').length
  const before = reads()
  await w.emit('agent.status.changed', { workspaceId: 'ws::/repo', paneKey: PANE, state: 'working', receivedAt: NOW })
  await w.request('epics.get', {})
  assert.equal(reads(), before)
  assert.ok(w.logs.some((l) => l.includes('API rate limit exceeded')))
  await w.deactivate()
})

const SHOP = 'SHOP-40'
const SHOP_URL = 'https://example.atlassian.net/browse/SHOP-40'
const jiraLink = { provider: 'jira', type: 'issue', number: 0, identifier: SHOP, url: SHOP_URL, jiraIdentifier: SHOP }
/** A worktree of acme/shop linked to the Jira epic SHOP-40, no Orca run. */
const PRS = 'gh api graphql -f query=query PullRequests'
const jiraLinked = (worktree: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  // First, or the epic query's `gh api graphql` answers it.
  [PRS]: fixture('gh-prs-by-number.json'),
  ...linkedOnly({ ...FOCUSED, path: '/w/shop', projectId: 'github:acme/shop', linkedIssue: null, linkedItems: [jiraLink], ...worktree }, {
    'orca jira issue': (args: string[]) => ({ ok: true, result: { ...fixture('orca-jira-issue-epic.json').result, key: args[2], url: `https://example.atlassian.net/browse/${args[2]}` } }),
    'orca jira search': fixture('orca-jira-search-children.json'),
    'gh pr list': fixture('gh-pr-list.json'),
    ...extra
  })
})
const jiraCalls = (cli: { calls: string[][] }) => cli.calls.filter((c) => c[1] === 'jira').length

test('a worktree linked to a Jira epic shows its children with their Jira states and the PRs naming their keys', async () => {
  const { w, cli, model } = await mount(jiraLinked())
  const epic = model.epics.find((e) => e.id === SHOP)!
  assert.equal(epic.source.kind, 'jira')
  assert.equal(epic.title, 'Checkout rework')
  assert.equal(epic.readError, null)
  assert.deepEqual(epic.tickets.map((t) => [t.id, t.status, t.state]), [['SHOP-41', 'In Progress', 'In review'], ['SHOP-42', 'To Do', 'Queued'], ['SHOP-43', 'Done', 'Merged']])
  assert.deepEqual(epic.tickets[0].prs.map((p) => p.number), [71, 70])
  assert.equal(epic.tickets[0].branch, 'feat/shop-41-coupon-field')
  assert.deepEqual(cli.calls.find((c) => c[1] === 'pr')!.slice(0, 5), ['gh', 'pr', 'list', '--repo', 'acme/shop'])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('two Jira epics in one repo share one gh pr list per read', async () => {
  const two = { ...FOCUSED, path: '/w/shop', projectId: 'github:acme/shop', linkedIssue: null, linkedItems: [jiraLink, { ...jiraLink, identifier: 'SHOP-50', jiraIdentifier: 'SHOP-50', url: 'https://example.atlassian.net/browse/SHOP-50' }] }
  const { w, cli, model } = await mount(jiraLinked(two))
  assert.deepEqual(model.epics.map((e) => e.id).sort(), ['SHOP-40', 'SHOP-50'])
  assert.equal(cli.calls.filter((c) => c[1] === 'pr').length, 1)
  await w.deactivate()
})

test('a merged PR last of the 200 listed still reaches its ticket, and only matched PRs get their checks read', async () => {
  const others = Array.from({ length: 199 }, (_, i) => ({ number: 1000 + i, title: `Other ${i}`, headRefName: `feat/other-${i}`, createdAt: '2026-12-08T00:00:00Z' }))
  const old = { number: 5, title: 'Receipt email', headRefName: 'feat/43-receipt', createdAt: '2026-01-01T00:00:00Z' }
  const merged = { ...fixture('gh-prs-by-number.json').data.repository.p70, number: 5, url: 'https://github.com/acme/shop/pull/5', headRefName: 'feat/43-receipt' }
  const { w, cli, model } = await mount(jiraLinked({}, { 'gh pr list': [...others, old], [PRS]: { data: { repository: { p5: merged } } } }))
  const t = model.epics.find((e) => e.id === SHOP)!.tickets.find((x) => x.id === 'SHOP-43')!
  assert.deepEqual(t.prs.map((p) => [p.number, p.state]), [[5, 'Merged']])
  const query = cli.calls.find((c) => c[2] === 'graphql' && c[4].includes('PullRequests'))![4]
  assert.deepEqual(query.match(/p\d+: pullRequest/g), ['p5: pullRequest'])
  await w.deactivate()
})

test('an objective with both a GitHub epic link and a Jira link is the GitHub epic', async () => {
  const runs = fixture('orca-run-list-full.json')
  runs.result.runs[0].objective = `${SHOP_URL} see ${EPIC_URL}`
  const { w, model } = await mount(jiraLinked({}, { 'orca orchestration run-list': runs, 'orca worktree list': { ok: true, result: { worktrees: [] } } }))
  assert.deepEqual(model.epics.map((e) => e.id), [EPIC])
  await w.deactivate()
})

test('a Jira link that is neither an Epic nor has children adds no epic', async () => {
  const story = { ok: true, result: { ...fixture('orca-jira-issue-epic.json').result, issueType: { name: 'Story' } } }
  const { w, model } = await mount(jiraLinked({}, { 'orca jira issue': story, 'orca jira search': { ok: true, result: [] } }))
  assert.deepEqual(model.epics, [])
  await w.deactivate()
})

test('a Jira-linked worktree with no repo still shows the epic, with no PRs', async () => {
  const { w, cli, model } = await mount(jiraLinked({ projectId: null }, { 'gh repo view': throws(new CliError('failed', 'not a git repository')) }))
  const epic = model.epics.find((e) => e.id === SHOP)!
  assert.equal(epic.tickets.length, 3)
  assert.ok(epic.tickets.every((t) => t.prs.length === 0))
  assert.equal(cli.calls.filter((c) => c[1] === 'pr').length, 0)
  await w.deactivate()
})

test('a Jira link in a saved environment reads Jira and the PRs through that environment', async () => {
  const answers = jiraLinked({}, {
    'orca worktree list': (args: string[]) => ({ ok: true, result: { worktrees: envOf(args) === 'env_dev' ? [{ ...FOCUSED, path: '/w/shop', projectId: 'github:acme/shop', linkedItems: [jiraLink] }] : [] } })
  })
  const { w, cli } = await mount(answers, { storage: { environments: ['env_dev'] } })
  await postedWhen(w, (m) => m.epics.some((e) => e.id === SHOP && e.tickets.length > 0))
  const jira = cli.calls.filter((c) => c[1] === 'jira')
  assert.ok(jira.length > 0)
  assert.ok(jira.every((c) => envOf(c) === 'env_dev'))
  const prs = cli.calls.map((c, i) => [c, cli.via[i]] as const).filter(([c]) => c[1] === 'pr')
  assert.ok(prs.length > 0)
  assert.ok(prs.every(([, env]) => env === 'env_dev'))
  await w.deactivate()
})

test('a Jira read error shows on the epic with Jira as its source, is logged once, and keeps the last read', async () => {
  const answers: Record<string, unknown> = jiraLinked()
  const { w } = await mount(answers)
  answers['orca jira search'] = { ok: false, error: { message: 'Jira is not connected' } }
  await w.request('epics.refresh', {})
  await w.request('epics.refresh', {})
  const epic = ((await w.request('epics.get', {})) as Model).epics.find((e) => e.id === SHOP)!
  assert.deepEqual(epic.readError, { source: 'jira', message: 'Jira is not connected' })
  assert.equal(epic.tickets.length, 3, 'the last read stays')
  assert.equal(w.logs.filter((l) => l.includes('Jira is not connected')).length, 1)
  await w.deactivate()
})

test('a rate-limited Jira read backs off with GitHub: a status event does not ask Jira again', async () => {
  const answers: Record<string, unknown> = jiraLinked()
  const { w, cli } = await mount(answers)
  answers['orca jira search'] = throws(new CliError('rate_limited', 'rate limit exceeded'))
  await w.request('epics.refresh', {})
  const before = jiraCalls(cli)
  await w.emit('agent.status.changed', { workspaceId: 'ws::/repo', paneKey: PANE, state: 'working', receivedAt: NOW })
  await w.request('epics.get', {})
  assert.equal(jiraCalls(cli), before)
  await w.deactivate()
})

test('Remove hides a Jira epic for good', async () => {
  const { w } = await mount(jiraLinked())
  await w.request('epic.remove', { epicId: SHOP })
  await w.request('epics.refresh', {})
  assert.deepEqual(((await w.request('epics.get', {})) as Model).epics, [])
  await w.deactivate()
})

test('a run whose objective holds a Jira browse link is that epic run, and a task titled by key is its lane', async () => {
  const answers: Record<string, unknown> = jiraLinked()
  const runs = fixture('orca-run-list-full.json')
  runs.result.runs[0].objective = `${SHOP_URL} Checkout rework`
  const tasks = fixture('orca-task-list-full.json')
  tasks.result.tasks[0].task_title = 'SHOP-42 Tax line'
  answers['orca orchestration run-list'] = runs
  answers['orca orchestration task-list'] = tasks
  const { w, model } = await mount({ ...answers, ...ORPHANED() })
  const epic = model.epics.find((e) => e.id === SHOP)!
  assert.equal(epic.tickets.find((t) => t.id === 'SHOP-42')!.state, 'Needs you')
  assert.equal(model.epics.length, 1)
  await w.deactivate()
})

test('a bare Jira key in a run objective is not an epic', async () => {
  const runs = fixture('orca-run-list-full.json')
  runs.result.runs[0].objective = 'CPDI-7139 Antigravity review'
  const { w, cli, model } = await mount(linkedOnly(undefined, { 'orca orchestration run-list': runs, 'orca worktree list': { ok: true, result: { worktrees: [] } } }))
  assert.deepEqual(model.epics, [])
  assert.equal(jiraCalls(cli), 0)
  await w.deactivate()
})

test('a Jira link in a run objective that is not an epic shows its key and link, with a read error naming Jira', async () => {
  const runs = fixture('orca-run-list-full.json')
  runs.result.runs[0].objective = `${SHOP_URL} Checkout rework`
  const story = { ok: true, result: { ...fixture('orca-jira-issue-epic.json').result, issueType: { name: 'Story' } } }
  const { w, model } = await mount(jiraLinked({}, { 'orca orchestration run-list': runs, 'orca worktree list': { ok: true, result: { worktrees: [] } }, 'orca jira issue': story, 'orca jira search': { ok: true, result: [] } }))
  const epic = model.epics.find((e) => e.id === SHOP)!
  assert.equal(epic.source.kind, 'jira')
  assert.equal(epic.url, SHOP_URL)
  assert.deepEqual(epic.readError, { source: 'jira', message: 'SHOP-40 is not a Jira epic' })
  await w.deactivate()
})

test('a refresh slower than 5 s logs the time of each phase', async () => {
  let t = NOW
  const { w } = await mount(jiraLinked(), {}, () => (t += 1_000))
  assert.ok(w.logs.some((l) => /^slow refresh \d+ ms: orca \d+ ms, links \d+ ms, github\/jira \d+ ms$/.test(l)), w.logs.join('\n'))
  await w.deactivate()
})

test('a quick refresh logs no time', async () => {
  const { w } = await mount(jiraLinked())
  assert.ok(!w.logs.some((l) => l.startsWith('slow refresh')))
  await w.deactivate()
})

test('first sight of a linked Jira epic reads it from Jira once: the link check\'s read is the epic\'s read', async () => {
  const { w, cli, model } = await mount(jiraLinked())
  assert.equal(model.epics.find((e) => e.id === SHOP)!.tickets.length, 3)
  assert.equal(cli.calls.filter((c) => c[1] === 'jira' && c[2] === 'issue').length, 1)
  assert.equal(cli.calls.filter((c) => c[1] === 'jira' && c[2] === 'search').length, 2, 'the tickets, then their subtasks')
  await w.deactivate()
})

test('a status event inside the GitHub wait makes no gh or Jira call', async () => {
  const { w, cli } = await mount(jiraLinked())
  const before = cli.calls.filter((c) => c[0] === 'gh' || c[1] === 'jira').length
  await w.emit('agent.status.changed', { workspaceId: 'ws::/repo', paneKey: PANE, state: 'working', receivedAt: NOW })
  await w.emit('agent.status.changed', { workspaceId: 'ws::/repo', paneKey: PANE, state: 'waiting', receivedAt: NOW })
  assert.equal(cli.calls.filter((c) => c[0] === 'gh' || c[1] === 'jira').length, before)
  await w.deactivate()
})

test('a poll gives a PR to the ticket its current title names, when the matched PRs stay the same', async () => {
  const answers: Record<string, unknown> = jiraLinked()
  const { w } = await mount(answers)
  answers['gh pr list'] = fixture('gh-pr-list.json').map((p: { number: number; title: string }) => (p.number === 70 ? { ...p, title: 'SHOP-42: tax model' } : p))
  const model = (await w.request('epics.refresh', {})) as Model
  const prsOf = (id: string) => model.epics.find((e) => e.id === SHOP)!.tickets.find((t) => t.id === id)!.prs.map((p) => p.number)
  assert.deepEqual(prsOf('SHOP-41'), [71])
  assert.deepEqual(prsOf('SHOP-42'), [70])
  await w.deactivate()
})

test('a poll reads the checks of a PR that newly names a ticket', async () => {
  const answers: Record<string, unknown> = jiraLinked()
  const { w, cli } = await mount(answers)
  const p72 = { ...fixture('gh-prs-by-number.json').data.repository.p70, number: 72, url: 'https://github.com/acme/shop/pull/72', headRefName: 'feat/shop-42-tax' }
  answers['gh pr list'] = [{ number: 72, title: 'Tax line', headRefName: 'feat/shop-42-tax', createdAt: '2026-12-08T11:00:00Z' }, ...fixture('gh-pr-list.json')]
  answers[PRS] = (args: string[]) => {
    const all = { ...fixture('gh-prs-by-number.json').data.repository, p72 }
    return { data: { repository: Object.fromEntries((args[3].match(/p\d+(?=: pullRequest)/g) ?? []).map((k) => [k, all[k]])) } }
  }
  const model = (await w.request('epics.refresh', {})) as Model
  assert.deepEqual(model.epics.find((e) => e.id === SHOP)!.tickets.find((t) => t.id === 'SHOP-42')!.prs.map((p) => p.number), [72])
  assert.ok(cli.calls.some((c) => c[2] === 'graphql' && c[4].includes('p72: pullRequest')))
  await w.deactivate()
})

test('a poll after an epic\'s run is replaced shows the new run\'s lanes', async () => {
  const answers: Record<string, unknown> = recorded()
  const { w } = await mount(answers)
  const runs = fixture('orca-run-list-full.json')
  runs.result.runs = [{ ...runs.result.runs[0], id: 'run_new', objective: `${EPIC_URL} Handwritten epic`, created_at: '2026-12-07T01:00:00Z' }]
  answers['orca orchestration run-list'] = runs
  answers['orca orchestration task-list'] = (args: string[]) => (args.includes('run_new') ? { ok: true, result: { tasks: [] } } : recorded()['orca orchestration task-list'])
  const model = (await w.request('epics.refresh', {})) as Model
  assert.notEqual(ticketOf(model).state, 'Needs you')
  await w.deactivate()
})

test('a Jira link added inside the GitHub wait gets no gh call from a status event', async () => {
  const answers: Record<string, unknown> = jiraLinked()
  const { w, cli } = await mount(answers)
  const shop50 = { ...jiraLink, identifier: 'SHOP-50', jiraIdentifier: 'SHOP-50', url: 'https://example.atlassian.net/browse/SHOP-50' }
  answers['orca worktree list'] = { ok: true, result: { worktrees: [{ ...FOCUSED, path: '/w/shop', projectId: 'github:acme/shop', linkedIssue: null, linkedItems: [jiraLink, shop50] }] } }
  const before = cli.calls.filter((c) => c[0] === 'gh' || c[1] === 'jira').length
  await w.emit('agent.status.changed', { workspaceId: 'ws::/repo', paneKey: PANE, state: 'working', receivedAt: NOW })
  assert.equal(cli.calls.filter((c) => c[0] === 'gh' || c[1] === 'jira').length, before)
  await w.deactivate()
})

test('a removed Jira epic that a worktree still links gets no PR list on a refresh', async () => {
  const { w, cli } = await mount(jiraLinked())
  await w.request('epic.remove', { epicId: SHOP })
  const before = cli.calls.filter((c) => c[1] === 'pr').length
  await w.request('epics.refresh', {})
  assert.equal(cli.calls.filter((c) => c[1] === 'pr').length, before)
  await w.deactivate()
})

/** A Jira epic linked from `/w/shop` in env_ssh, worked by a run whose objective names no epic, in lane worktrees made from `/w/shop`. */
function lanesByLineage(): Record<string, unknown> {
  // The focused worktree.
  const parent = SPIKE
  const lane = (n: number, task: string) => ({
    id: `repo1::/w/shop-${n}`, path: `/w/shop-${n}`, projectId: 'github:acme/shop', linkedItems: [], parentWorktreeId: parent,
    lineage: { origin: 'orchestration', capture: { source: 'orchestration-context', confidence: 'explicit' }, orchestrationRunId: 'run_lanes', taskId: task, parentWorktreeId: parent, createdByTerminalHandle: 'term_c' }
  })
  const worktrees = [{ id: parent, path: '/w/shop', projectId: 'github:acme/shop', linkedIssue: null, linkedItems: [jiraLink], childWorktreeIds: [`${parent}-1`, `${parent}-2`] }, lane(1, 'task_a'), lane(2, 'task_d')]
  const runs = fixture('orca-run-list-full.json')
  runs.result.runs = [{ ...runs.result.runs[0], id: 'run_lanes', objective: 'Ship the checkout work in lanes' }]
  const tasks = fixture('orca-task-list-full.json')
  const t0 = tasks.result.tasks[0]
  // A review task is listed before the lane it reviews, as Orca lists them.
  tasks.result.tasks = [
    { ...t0, id: 'task_a', task_title: 'SHOP-41 Coupon field', status: 'dispatched', dispatch_id: 'ctx_1' },
    { ...t0, id: 'task_b', task_title: 'Review SHOP-41 diff (cc4b47)', status: 'completed', parent_id: 'task_a', dispatch_id: null },
    { ...t0, id: 'task_c', task_title: 'Review SHOP-42 diff', status: 'dispatched', parent_id: 'task_d', dispatch_id: 'ctx_2' },
    { ...t0, id: 'task_d', task_title: 'SHOP-42 Tax line', status: 'dispatched', dispatch_id: 'ctx_3' }
  ]
  const workers = fixture('orca-worker-list-asking.json')
  const w0 = workers.result.workers[0]
  workers.result.workers = [['ctx_1', 'task_a'], ['ctx_2', 'task_c'], ['ctx_3', 'task_d']].map(([dispatchId, taskId], i) => ({ ...w0, dispatchId, taskId, terminal: `term_${i}`, attention: [] }))
  const onSsh = (value: unknown, none: unknown) => (args: string[]) => (envOf(args) === 'env_ssh' ? value : none)
  return jiraLinked({}, {
    'orca worktree list': onSsh({ ok: true, result: { worktrees } }, { ok: true, result: { worktrees: [] } }),
    'orca orchestration run-list': onSsh(runs, { ok: true, result: { runs: [] } }),
    'orca orchestration task-list': tasks,
    'orca orchestration worker-list': workers,
    'orca orchestration inbox': { ok: true, result: { messages: [] } },
    'gh pr list': []
  })
}

test('a run found by its lane worktrees\' lineage is its epic\'s run: its dispatched lanes run and hold lanes, a review task is no lane', async () => {
  const { w, cli } = await mount(lanesByLineage(), { storage: { environments: ['env_ssh'] } })
  const model = await postedWhen(w, (m) => m.epics.some((e) => e.id === SHOP && e.counts.activeLanes > 0))
  const epic = model.epics.find((e) => e.id === SHOP)!
  assert.deepEqual(epic.tickets.map((t) => [t.id, t.state]), [['SHOP-41', 'Running'], ['SHOP-42', 'Running'], ['SHOP-43', 'Merged']])
  assert.equal(epic.counts.activeLanes, 2)
  assert.equal(model.lanes.inUse, 2)
  assert.ok(cli.calls.filter((c) => c[2] === 'task-list').every((c) => envOf(c) === 'env_ssh'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a run whose objective names another epic stays that epic\'s, whatever its lanes\' lineage', async () => {
  const answers = lanesByLineage()
  const runs = fixture('orca-run-list-full.json')
  runs.result.runs = [{ ...runs.result.runs[0], id: 'run_lanes', objective: 'https://example.atlassian.net/browse/SHOP-90 Other epic' }]
  const { w } = await mount({ ...answers, 'orca orchestration run-list': (args: string[]) => (envOf(args) === 'env_ssh' ? runs : { ok: true, result: { runs: [] } }) }, { storage: { environments: ['env_ssh'] } })
  const model = await postedWhen(w, (m) => m.epics.some((e) => e.id === SHOP && e.tickets.length > 0))
  assert.ok(model.epics.find((e) => e.id === SHOP)!.tickets.every((t) => t.state !== 'Running'))
  await w.deactivate()
})

test('the back-off starts at 60 s, doubles up to 5 min, and ignores an error that is not about reaching the runtime', () => {
  assert.equal(nextBackoff('timed out', undefined), BACKOFF_MS)
  assert.equal(nextBackoff('Could not connect to the remote Orca runtime at ws://127.0.0.1:4000', BACKOFF_MS), 2 * BACKOFF_MS)
  assert.equal(nextBackoff('timed out', MAX_BACKOFF_MS), MAX_BACKOFF_MS)
  assert.equal(nextBackoff('connection lost', undefined), null)
})

test('a tracked environment that cannot be reached is skipped for its back-off, logged once per back-off, and asked again after without the refresh waiting', async () => {
  const dead = { ok: false, error: { message: 'Could not connect to the remote Orca runtime at ws://127.0.0.1:4000: the host did not answer' } }
  const isDead = (value: unknown) => (args: string[]) => (envOf(args) === 'env_dead' ? dead : value)
  let t = NOW
  const answers = jiraLinked()
  // An epic started there keeps the environment tracked.
  const { w, cli } = await mount(
    { ...answers, 'orca worktree list': isDead(answers['orca worktree list']), 'orca orchestration run-list': isDead({ ok: true, result: { runs: [] } }) },
    { storage: { environments: ['env_dead'], epics: { [EPIC]: { startedAt: '2026-12-06T01:30:00.000Z', startedBy: 'start-epic', environment: 'env_dead' } } } },
    () => t
  )
  const asked = () => cli.calls.filter((c) => envOf(c) === 'env_dead').length
  // The run list and terminal list, the worktree list and the workspaces.
  assert.equal(asked(), 4)
  const event = () => w.emit('agent.status.changed', { workspaceId: 'ws::/repo', paneKey: PANE, state: 'working', receivedAt: NOW })
  await event()
  t += BACKOFF_MS - 1
  await event()
  assert.equal(asked(), 4, 'a refresh inside the back-off does not ask it')
  t += 1
  await event()
  assert.equal(asked(), 7, 'its workspaces wait until a list answers')
  t += BACKOFF_MS
  await event()
  assert.equal(asked(), 7, 'the second back-off is 120 s')
  assert.equal(w.logs.filter((l) => l.includes('env_dead') && l.endsWith('skipped for 60 s')).length, 1)
  assert.equal(w.logs.filter((l) => l.includes('env_dead') && l.endsWith('skipped for 120 s')).length, 1)
  assert.ok(((await w.request('epics.get', {})) as Model).epics.some((e) => e.id === SHOP))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

const statusEvent = (w: Awaited<ReturnType<typeof mount>>['w']) => w.emit('agent.status.changed', { workspaceId: 'ws::/repo', paneKey: PANE, state: 'working', receivedAt: NOW })
const onEnv = (env: string, value: unknown, none: unknown) => (args: string[]) => (envOf(args) === env ? value : none)
const noRuns = { ok: true, result: { runs: [] } }
const noWorktrees = { ok: true, result: { worktrees: [] } }
const shopIn = (env: string) => ({ 'orca worktree list': onEnv(env, { ok: true, result: { worktrees: [{ ...FOCUSED, path: '/w/shop', projectId: 'github:acme/shop', linkedItems: [jiraLink] }] } }, noWorktrees), 'orca orchestration run-list': noRuns })

test('a forced Refresh asks a tracked environment in back-off again, so a reconnected host shows at once', async () => {
  let up = false
  const dead = { ok: false, error: { message: 'Could not connect to the remote Orca runtime at ws://127.0.0.1:4000: the host did not answer' } }
  const answers = jiraLinked({}, shopIn('env_x'))
  const list = answers['orca worktree list'] as unknown as (args: string[]) => unknown
  const { w } = await mount(
    { ...answers, 'orca worktree list': (args: string[]) => (!up && envOf(args) === 'env_x' ? dead : list(args)), 'orca orchestration run-list': (args: string[]) => (!up && envOf(args) === 'env_x' ? dead : noRuns) },
    { storage: { environments: ['env_x'], epics: { [SHOP]: { startedAt: '2026-12-06T01:30:00.000Z', startedBy: 'start-epic', environment: 'env_x' } } } }
  )
  assert.ok(w.logs.some((l) => l.includes('env_x') && l.endsWith('skipped for 60 s')))
  up = true
  const model = (await w.request('epics.refresh', {})) as Model
  assert.equal(model.epics.find((e) => e.id === SHOP)!.tickets.length, 3)
  assert.equal(model.epics.find((e) => e.id === SHOP)!.readError, null)
  await w.deactivate()
})

test('a refresh reads only the saved environments that hold an epic, run or link, not the others', async () => {
  const { w, cli } = await mount(jiraLinked({}, shopIn('env_dev')), { storage: { environments: ['env_dev', 'env_other'] } })
  const before = cli.calls.length
  await statusEvent(w)
  const after = cli.calls.slice(before)
  assert.ok(after.some((c) => envOf(c) === 'env_dev'))
  assert.ok(!after.some((c) => envOf(c) === 'env_other'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('the sweep finds a new link on an untracked environment within 5 min, without holding up the refresh', async () => {
  let t = NOW
  let other: unknown = noWorktrees
  const answers = { ...jiraLinked({}, shopIn('env_dev')) }
  const dev = answers['orca worktree list'] as unknown as (args: string[]) => unknown
  const link50 = { ...jiraLink, identifier: 'SHOP-50', jiraIdentifier: 'SHOP-50', url: 'https://example.atlassian.net/browse/SHOP-50' }
  ;(answers as Record<string, unknown>)['orca worktree list'] = (args: string[]) => (envOf(args) === 'env_other' ? other : dev(args))
  const { w, cli } = await mount(answers, { storage: { environments: ['env_dev', 'env_other'] } }, () => t)
  other = { ok: true, result: { worktrees: [{ ...FOCUSED, path: '/w/shop2', projectId: 'github:acme/shop', linkedItems: [link50] }] } }
  const before = cli.calls.length
  await statusEvent(w)
  assert.ok(!cli.calls.slice(before).some((c) => envOf(c) === 'env_other'), 'no sweep before 5 min')
  t += SWEEP_MS
  await statusEvent(w)
  const readOther = () => cli.calls.slice(before).some((c) => envOf(c) === 'env_other' && c[1] === 'terminal')
  for (let i = 0; i < 200 && !readOther(); i++) await new Promise((r) => setTimeout(r, 10))
  assert.ok(readOther(), 'the find is read by a refresh at once')
  await postedWhen(w, (m) => m.epics.some((e) => e.id === 'SHOP-50'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('the first screen never waits on an untracked environment that does not answer', async () => {
  const hangs = (value: unknown) => (args: string[]) => (envOf(args) === 'env_dead' ? new Promise(() => {}) : value)
  const answers = linkedOnly()
  const { w, cli, model } = await mount(
    { ...answers, 'orca worktree list': hangs(answers['orca worktree list']), 'orca orchestration run-list': hangs(answers['orca orchestration run-list']) },
    { storage: { environments: ['env_dead'] } }
  )
  assert.equal(model.epics.find((e) => e.id === EPIC)!.tickets.length, 4)
  // Only the sweep asks it: the worktree, run and terminal lists.
  assert.deepEqual(cli.calls.filter((c) => envOf(c) === 'env_dead').map((c) => c[1]).sort(), ['orchestration', 'terminal', 'worktree'])
  await w.deactivate()
})

test('a find shows while another untracked environment hangs, and a forced Refresh never waits on that one', async () => {
  const link50 = { ...jiraLink, identifier: 'SHOP-50', jiraIdentifier: 'SHOP-50', url: 'https://example.atlassian.net/browse/SHOP-50' }
  const hangs = (value: (args: string[]) => unknown) => (args: string[]) => (envOf(args) === 'env_dead' ? new Promise(() => {}) : value(args))
  const answers = jiraLinked({}, {
    'orca worktree list': hangs((args) => ({ ok: true, result: { worktrees: envOf(args) === 'env_other' ? [{ ...FOCUSED, path: '/w/shop2', projectId: 'github:acme/shop', linkedItems: [link50] }] : [] } })),
    'orca orchestration run-list': hangs(() => noRuns),
    'orca terminal list': hangs(() => fixture('orca-terminal-list.json'))
  })
  const { w, cli } = await mount(answers, { storage: { environments: ['env_dead', 'env_other'] } })
  await postedWhen(w, (m) => m.epics.some((e) => e.id === 'SHOP-50'))
  const dead = () => cli.calls.filter((c) => envOf(c) === 'env_dead').length
  const before = dead()
  const model = (await w.request('epics.refresh', {})) as Model
  assert.ok(model.epics.some((e) => e.id === 'SHOP-50'))
  assert.equal(dead(), before, 'the sweep still asking it starts no second ask')
  await w.deactivate()
})

test('a link the sweep finds is checked by the refresh it starts, inside the GitHub wait', async () => {
  const link50 = { ...jiraLink, identifier: 'SHOP-50', jiraIdentifier: 'SHOP-50', url: 'https://example.atlassian.net/browse/SHOP-50' }
  const answers = jiraLinked({}, {
    'orca worktree list': (args: string[]) => ({
      ok: true,
      result: { worktrees: envOf(args) === 'env_other' ? [{ ...FOCUSED, path: '/w/shop2', projectId: 'github:acme/shop', linkedItems: [link50] }] : [{ ...FOCUSED, path: '/w/shop', projectId: 'github:acme/shop', linkedItems: [jiraLink] }] }
    })
  })
  // The clock never moves: this computer's epic read starts the GitHub wait first.
  const { w, model } = await mount(answers, { storage: { environments: ['env_other'] } })
  assert.ok(model.epics.some((e) => e.id === SHOP))
  await postedWhen(w, (m) => m.epics.some((e) => e.id === 'SHOP-50'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a link the sweep finds while GitHub rate-limits waits for the back-off', async () => {
  const link50 = { ...jiraLink, identifier: 'SHOP-50', jiraIdentifier: 'SHOP-50', url: 'https://example.atlassian.net/browse/SHOP-50' }
  const answers = jiraLinked({}, {
    'orca worktree list': (args: string[]) => ({
      ok: true,
      result: { worktrees: envOf(args) === 'env_other' ? [{ ...FOCUSED, path: '/w/shop2', projectId: 'github:acme/shop', linkedItems: [link50] }] : [{ ...FOCUSED, path: '/w/shop', projectId: 'github:acme/shop', linkedItems: [jiraLink] }] }
    }),
    // This computer's link check hits the rate limit first, so GitHub backs off.
    'orca jira issue': throws(new CliError('rate_limited', 'API rate limit exceeded'))
  })
  const { w, cli } = await mount(answers, { storage: { environments: ['env_other'] } })
  await statusEvent(w)
  await statusEvent(w)
  assert.ok(cli.calls.some((c) => envOf(c) === 'env_other' && c[1] === 'worktree'), 'the sweep listed the other host')
  assert.ok(!cli.calls.some((c) => c.includes('SHOP-50')), 'no check of the found link during the back-off')
  assert.ok(!cli.calls.some((c) => envOf(c) === 'env_other' && c[0] === 'gh'), 'no PR list through the found host')
  await w.deactivate()
})

test('the refresh a find starts reads the sweep\'s lists instead of asking the host again', async () => {
  const link50 = { ...jiraLink, identifier: 'SHOP-50', jiraIdentifier: 'SHOP-50', url: 'https://example.atlassian.net/browse/SHOP-50' }
  const answers = jiraLinked({}, {
    'orca worktree list': (args: string[]) => ({ ok: true, result: { worktrees: envOf(args) === 'env_other' ? [{ ...FOCUSED, path: '/w/shop2', projectId: 'github:acme/shop', linkedItems: [link50] }] : [] } })
  })
  const { w, cli } = await mount(answers, { storage: { environments: ['env_other'] } })
  await postedWhen(w, (m) => m.epics.some((e) => e.id === 'SHOP-50'))
  const lists = cli.calls.filter((c) => envOf(c) === 'env_other' && (`${c[1]} ${c[2]}` === 'worktree list' || c[1] === 'terminal' || c[2] === 'run-list'))
  assert.equal(lists.length, 3)
  await statusEvent(w)
  assert.equal(cli.calls.filter((c) => envOf(c) === 'env_other' && `${c[1]} ${c[2]}` === 'worktree list').length, 2, 'the next refresh asks it')
  await w.deactivate()
})

test('a found environment whose read fails stays found, and the next refresh reads it again', async () => {
  let terminals = 0
  const base = recorded()
  const runList = (args: string[]) => (envOf(args) === 'env_other' ? base['orca orchestration run-list'] : noRuns)
  const answers = {
    ...base,
    'orca orchestration run-list': runList,
    'orca worktree list': noWorktrees,
    // The sweep's terminal list fails with no back-off, so the refresh it starts fails to read the runs.
    'orca terminal list': (args: string[]) => (envOf(args) === 'env_other' && ++terminals === 1 ? { ok: false, error: { message: 'list broke' } } : base['orca terminal list'])
  }
  const { w, cli } = await mount(answers, { storage: { environments: ['env_other'] } })
  const runLists = () => cli.calls.filter((c) => envOf(c) === 'env_other' && c[2] === 'run-list').length
  assert.equal(terminals, 1, 'the sweep asked it')
  // Waits for the refresh the find started, which fails to read it.
  await statusEvent(w)
  const before = runLists()
  await statusEvent(w)
  assert.equal(runLists(), before + 1)
  assert.ok(((await w.request('epics.get', {})) as Model).epics.some((e) => e.id === EPIC))
  await w.deactivate()
})

test('a run tied by lineage is untied once its parent worktree no longer links the epic', async () => {
  const answers = lanesByLineage()
  const list = answers['orca worktree list'] as unknown as (args: string[]) => { ok: true; result: { worktrees: Record<string, unknown>[] } }
  let unlinked = false
  const { w } = await mount(
    { ...answers, 'orca worktree list': (args: string[]) => {
      const r = list(args)
      return unlinked ? { ok: true, result: { worktrees: r.result.worktrees.map((x) => (x.path === '/w/shop' ? { ...x, linkedItems: [] } : x)) } } : r
    } },
    { storage: { environments: ['env_ssh'], epics: { [SHOP]: { startedAt: '2026-12-06T01:30:00.000Z', startedBy: 'start-epic', environment: 'env_ssh' } } } }
  )
  await postedWhen(w, (m) => m.epics.some((e) => e.id === SHOP && e.counts.activeLanes === 2))
  unlinked = true
  await statusEvent(w)
  const epic = ((await w.request('epics.get', {})) as Model).epics.find((e) => e.id === SHOP)!
  assert.equal(epic.counts.activeLanes, 0)
  assert.ok(epic.tickets.every((t) => t.state !== 'Running'))
  await w.deactivate()
})

test('focusing a workspace on an untracked environment reads that environment at once', async () => {
  let focus: unknown = {}
  const answers = { ...runIn('env_dev'), 'orca orchestration run-list': noRuns, 'orca worktree list': noWorktrees }
  const { w, cli } = await mount(answers, { storage: { environments: ['env_dev'] }, results: { ...sshWorkspace, 'workspace.readContext': () => focus } })
  let before = cli.calls.length
  await statusEvent(w)
  assert.ok(!cli.calls.slice(before).some((c) => envOf(c) === 'env_dev' && c[1] === 'orchestration'))
  focus = sshWorkspace['workspace.readContext']
  before = cli.calls.length
  await statusEvent(w)
  assert.ok(cli.calls.slice(before).some((c) => envOf(c) === 'env_dev' && c[2] === 'run-list'))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('an environment whose only link is a plain GitHub issue is not read on a refresh', async () => {
  const plain = { data: { repository: { issue: { ...fixture('gh-epic-handwritten.json').data.repository.issue, subIssues: { nodes: [] } } } } }
  const answers = jiraLinked({}, {
    ...shopIn('env_dev'),
    'orca worktree list': (args: string[]) => ({ ok: true, result: { worktrees: envOf(args) === 'env_dev' ? [{ ...FOCUSED, path: '/w/shop', projectId: 'github:acme/shop', linkedItems: [jiraLink] }] : envOf(args) === 'env_other' ? [{ ...FOCUSED, path: '/w/app', projectId: 'github:acme/app', linkedIssue: 5 }] : [] } }),
    'gh api graphql': plain
  })
  const { w, cli } = await mount(answers, { storage: { environments: ['env_dev', 'env_other'] } })
  // The sweep finds the link, and a refresh learns it is a plain issue.
  const checked = () => cli.calls.some((c, i) => c[0] === 'gh' && cli.via[i] === 'env_other')
  for (let i = 0; i < 300 && !checked(); i++) await new Promise((r) => setTimeout(r, 10))
  assert.ok(checked())
  await statusEvent(w)
  const before = cli.calls.length
  await statusEvent(w)
  assert.ok(!cli.calls.slice(before).some((c) => envOf(c) === 'env_other'))
  await w.deactivate()
})

test('an epic whose environment cannot be reached keeps its tickets and gets no Jira or gh read through it', async () => {
  let t = NOW
  let up = true
  const answers = jiraLinked({}, shopIn('env_x'))
  const dead = { ok: false, error: { message: 'Could not connect to the remote Orca runtime at ws://127.0.0.1:4000: the host did not answer' } }
  const list = answers['orca worktree list'] as unknown as (args: string[]) => unknown
  const { w, cli } = await mount(
    { ...answers, 'orca worktree list': (args: string[]) => (!up && envOf(args) === 'env_x' ? dead : list(args)), 'orca orchestration run-list': (args: string[]) => (!up && envOf(args) === 'env_x' ? dead : noRuns) },
    { storage: { environments: ['env_x'] } },
    () => t
  )
  await postedWhen(w, (m) => m.epics.some((e) => e.id === SHOP && e.tickets.length === 3))
  up = false
  t += GITHUB_MS
  // This refresh's early reads go out before it learns the runtime is down.
  await w.request('epics.refresh', {})
  const before = cli.calls.length
  t += GITHUB_MS
  await w.request('epics.refresh', {})
  const tracker = cli.calls.map((c, i) => [c, cli.via[i]] as const).slice(before).filter(([c, via]) => (c[1] === 'jira' && envOf(c) === 'env_x') || (c[0] === 'gh' && via === 'env_x'))
  assert.deepEqual(tracker, [])
  assert.equal(((await w.request('epics.get', {})) as Model).epics.find((e) => e.id === SHOP)!.tickets.length, 3)
  await w.deactivate()
})

/** Answers whose recorded run hangs once `hang` is set, so a test sees what is posted before any CLI read returns. */
function hangable(answers = recorded()) {
  const gate = { hang: false }
  for (const k of Object.keys(answers)) {
    const a = answers[k]
    answers[k] = (args: string[]) => (gate.hang ? new Promise(() => {}) : typeof a === 'function' ? (a as (x: string[]) => unknown)(args) : a)
  }
  return { gate, answers }
}
const switchTo = (w: Awaited<ReturnType<typeof mount>>['w'], workspaceId: string | null, path = '/w/other') => {
  w.host.respond('workspace.readContext', workspaceId ? focusOn(workspaceId, path)['workspace.readContext'] : null)
  if (workspaceId) w.host.respond('workspace.list', focusOn(workspaceId, path)['workspace.list'])
  return w.emit('workspace.changed', { context: workspaceId ? { workspaceId, branch: 'main', displayName: 'repo', terminals: [] } : null })
}
const lastPosted = (w: Awaited<ReturnType<typeof mount>>['w']) => w.posts.filter((p) => p.event === 'epics.changed').at(-1)!.payload as Model

test('a switch posts the new workspace\'s model at once, before any CLI read returns, and a switch back shows the epic again from memory', async () => {
  const { gate, answers } = hangable()
  const { w, model } = await mount(answers)
  assert.deepEqual(model.epics.map((e) => e.id), [EPIC])
  gate.hang = true
  const posts = w.posts.length
  await switchTo(w, 'repo1::/w/other')
  const after = w.posts.slice(posts).map((p) => p.payload as Model)
  assert.ok(after.length > 0, 'posted without waiting on the CLI')
  assert.ok(after.every((m) => m.epics.length === 0 && m.runs.length === 0 && m.activity.length === 0), 'never the old workspace\'s work')
  assert.deepEqual(lastPosted(w).lanes, model.lanes, 'the lane count stays global')
  assert.deepEqual(((await w.request('epics.get', {})) as Model).epics, [])
  await switchTo(w, SPIKE, SPIKE_PATH)
  assert.deepEqual(lastPosted(w).epics.map((e) => e.id), [EPIC])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a refresh that began before a switch posts only the new workspace\'s work when it ends', async () => {
  const answers = recorded()
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  const runs = answers['orca orchestration run-list']
  let hold = false
  answers['orca orchestration run-list'] = async () => (hold ? (await held, runs) : runs)
  const { w } = await mount(answers)
  hold = true
  const refreshing = w.request('epics.refresh', {})
  await new Promise((r) => setTimeout(r, 20))
  const posts = w.posts.length
  await switchTo(w, 'repo1::/w/other')
  release()
  const out = (await refreshing) as Model
  assert.deepEqual(out.epics, [])
  assert.ok(w.posts.slice(posts).every((p) => (p.payload as Model).epics.length === 0))
  await w.deactivate()
})

test('an event that only renames a terminal in the same workspace posts nothing and reads nothing', async () => {
  const { w, cli } = await mount()
  await w.emit('workspace.changed', { context: { workspaceId: SPIKE, branch: 'main', displayName: 'repo', terminals: [] } })
  const calls = cli.calls.length
  const posts = w.posts.length
  await w.emit('workspace.changed', { context: { workspaceId: SPIKE, branch: 'main', displayName: 'repo', terminals: [{ id: 't1', title: 'renamed' }] } })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(cli.calls.length, calls)
  assert.equal(w.posts.length, posts)
  await w.deactivate()
})

test('a workspace with no work, and no focused workspace, get the empty model; the status bar still counts all work', async () => {
  const other = await mount(recorded(), { results: focusOn('repo1::/w/other', '/repo/other') })
  assert.deepEqual([other.model.epics, other.model.runs, other.model.activity], [[], [], []])
  assert.equal((other.w.host.callsOf('statusBar.update').at(-1) as { visible: boolean }).visible, true)
  await other.w.deactivate()
  const none = await mount(recorded(), { results: { 'workspace.readContext': null } })
  assert.deepEqual([none.model.epics, none.model.runs], [[], []])
  await switchTo(none.w, null)
  assert.deepEqual(none.w.refusals, [])
  await none.w.deactivate()
})

test('switching to a workspace on an SSH host whose environment is not saved yet shows nothing first, then its run once located and read', async () => {
  const { w, cli } = await mount(runIn('env_dev'), { results: { 'workspace.readContext': null } })
  assert.ok(!cli.calls.some((c) => envOf(c) === 'env_dev'))
  w.host.respond('workspace.list', sshWorkspace['workspace.list'])
  w.host.respond('workspace.readContext', sshWorkspace['workspace.readContext'])
  await w.emit('workspace.changed', { context: sshWorkspace['workspace.readContext'] })
  assert.deepEqual(lastPosted(w).epics, [])
  const shown = await postedWhen(w, (m) => m.epics.some((e) => e.id === EPIC))
  assert.equal(ticketOf(shown).state, 'Needs you')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

const UUID = '7d1e2f3a-4b5c-4d6e-8f70-81a2b3c4d5e6'
/** As this computer names the SSH workspace; the host's own list calls itself `local`. */
const IDENTITY = `identity:wt2:ssh-devbox:${UUID}`
const identityRow = (over: Record<string, unknown> = {}) => ({
  id: 'devrepo::/workspace/app',
  path: '/workspace/app',
  projectId: 'github:acme/app',
  identity: { key: `wt2:local:${UUID}`, executionHostId: 'local', instanceId: UUID },
  instanceId: UUID,
  hostId: 'local',
  address: { environment: 'local', worktree: `identity:wt2:local:${UUID}` },
  ...over
})
/** The owner's case: no list row has the identity id and no Orca answers a lookup for it; only env_dev's worktree list holds its row. */
const atIdentity = (answers: Record<string, unknown>, row: Record<string, unknown>) => ({
  ...answers,
  'orca worktree show': { ok: false, error: { message: 'selector_not_found' } },
  'orca worktree list': (args: string[]) => ({ ok: true, result: { worktrees: envOf(args) === 'env_dev' ? [row] : [] } })
})
const identityFocus = {
  'workspace.readContext': { workspaceId: IDENTITY, branch: 'main', displayName: 'app', terminals: [] },
  'workspace.list': { workspaces: [], truncated: false }
}

test('an identity: workspace shows the epic its worktree links, matched by instance id, refresh after refresh', async () => {
  const answers = atIdentity(linkedOnly(), identityRow({ linkedIssue: 99 }))
  const { w } = await mount(answers, { storage: { environments: ['env_dev'] }, results: identityFocus })
  await postedWhen(w, (m) => m.epics.some((e) => e.id === EPIC))
  assert.deepEqual(((await w.request('epics.refresh', {})) as Model).epics.map((e) => e.id), [EPIC])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('an identity: workspace shows the run whose terminal is in its worktree\'s folder, once its row is matched', async () => {
  const answers = atIdentity(runIn('env_dev'), identityRow())
  const { w } = await mount(answers, { storage: { environments: ['env_dev'] }, results: identityFocus })
  const shown = await postedWhen(w, (m) => m.epics.some((e) => e.id === EPIC))
  assert.equal(ticketOf(shown).state, 'Needs you')
  assert.deepEqual(((await w.request('epics.refresh', {})) as Model).epics.map((e) => e.id), [EPIC])
  await w.deactivate()
})

test('a switch to an identity: workspace whose row a list already holds posts its epic from memory, before any CLI read', async () => {
  const { gate, answers } = hangable(atIdentity(runIn('env_dev'), identityRow()))
  const { w } = await mount(answers, { storage: { environments: ['env_dev'] } })
  await w.request('epics.refresh', {})
  assert.deepEqual(lastPosted(w).epics, [])
  gate.hang = true
  w.host.respond('workspace.readContext', identityFocus['workspace.readContext'])
  w.host.respond('workspace.list', identityFocus['workspace.list'])
  await w.emit('workspace.changed', { context: identityFocus['workspace.readContext'] })
  assert.deepEqual(lastPosted(w).epics.map((e) => e.id), [EPIC])
  await w.deactivate()
})

test('an identity: workspace whose list row records no host still takes its folder from that row, once its environment is located', async () => {
  const results = {
    'workspace.readContext': { workspaceId: IDENTITY, branch: 'main', displayName: 'app', terminals: [] },
    'workspace.list': { workspaces: [{ id: 'wt_ssh', kind: 'worktree', name: 'app', path: '/workspace/app', branch: 'main', hostId: null }], truncated: false }
  }
  const { w } = await mount(runIn('env_dev'), { results })
  await w.request('epics.open', {})
  assert.equal(ticketOf((await w.request('epics.refresh', {})) as Model).state, 'Needs you')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

/** The host's own name for the SSH workspace, beside this computer's own clone with the same name and branch. */
const LOCAL_IDENTITY = `identity:wt2:local:${UUID}`
const besideClone = {
  'workspace.readContext': { workspaceId: LOCAL_IDENTITY, branch: 'main', displayName: 'app', terminals: [] },
  'workspace.list': { workspaces: [{ id: 'wt_clone', kind: 'worktree', name: 'app', path: '/repo/app', branch: 'main', hostId: 'local' }], truncated: false }
}

test('epic.start never launches an identity:wt2:local: workspace in this computer\'s same-name clone', async () => {
  const { w } = await mount(onSsh('github:acme/app'), { results: besideClone })
  await w.request('epic.start', { epicId: EPIC_URL })
  assert.deepEqual(w.host.callsOf('agent.launch').map((p) => (p as { workspaceId: string }).workspaceId), [LOCAL_IDENTITY])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('an identity: workspace beside a same-name clone here shows the SSH workspace\'s run, and is still looked up', async () => {
  const { w, cli } = await mount(atIdentity(runIn('env_dev'), identityRow()), { storage: { environments: ['env_dev'] }, results: besideClone })
  const shown = await postedWhen(w, (m) => m.epics.some((e) => e.id === EPIC))
  assert.equal(ticketOf(shown).state, 'Needs you')
  assert.ok(cli.calls.some((c) => c[1] === 'worktree' && c[2] === 'show' && c.includes(LOCAL_IDENTITY)))
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('an identity: workspace whose instance id no row has shows nothing', async () => {
  const answers = atIdentity(runIn('env_dev'), identityRow({ identity: { key: 'wt2:local:other' }, instanceId: 'other', address: null }))
  const { w, cli } = await mount(answers, { storage: { environments: ['env_dev'] }, results: identityFocus })
  assert.deepEqual(((await w.request('epics.refresh', {})) as Model).epics, [])
  assert.ok(cli.calls.some((c) => c[2] === 'list' && c[1] === 'worktree' && envOf(c) === 'env_dev'))
  await w.deactivate()
})

test('a run whose terminals closed still belongs to its workspace, after a reload too', async () => {
  const answers = recorded()
  const { w, model } = await mount(answers)
  assert.deepEqual(model.epics.map((e) => e.id), [EPIC])
  answers['orca terminal list'] = { ok: true, result: { terminals: [] } }
  assert.deepEqual(((await w.request('epics.refresh', {})) as Model).epics.map((e) => e.id), [EPIC])
  const storage = w.host.data().storage as Record<string, never>
  await w.deactivate()
  const again = await mount(answers, { storage })
  assert.deepEqual(again.model.epics.map((e) => e.id), [EPIC])
  await again.w.deactivate()
})

test('a worktree owns the epic run whose lanes were made from it, with no terminal open', async () => {
  const answers = recorded()
  answers['orca terminal list'] = { ok: true, result: { terminals: [] } }
  answers['orca worktree list'] = { ok: true, result: { worktrees: [
    { id: SPIKE, path: SPIKE_PATH, linkedItems: [] },
    { id: 'repo1::/w/lane', path: '/w/lane', linkedItems: [], lineage: { orchestrationRunId: 'run_a270521eb439', parentWorktreeId: SPIKE } }
  ] } }
  const { w, model } = await mount(answers)
  assert.deepEqual(model.epics.map((e) => e.id), [EPIC])
  await w.deactivate()
})

test('a prompt-started epic stays in its workspace after its coordinator closes before a lane, and the lane\'s worktree goes', async () => {
  const answers = recorded()
  const terminals = fixture('orca-terminal-list.json')
  for (const t of terminals.result.terminals) if (t.handle === LANE) Object.assign(t, { worktreeId: 'repo1::/w/lane', worktreePath: '/w/lane' })
  answers['orca terminal list'] = terminals
  const { w, model } = await mount(answers)
  assert.deepEqual(model.epics.map((e) => e.id), [EPIC])
  answers['orca terminal list'] = { ok: true, result: { terminals: terminals.result.terminals.filter((t: { handle: string }) => t.handle === LANE) } }
  assert.deepEqual(((await w.request('epics.refresh', {})) as Model).epics.map((e) => e.id), [EPIC])
  answers['orca terminal list'] = { ok: true, result: { terminals: [] } }
  assert.deepEqual(((await w.request('epics.refresh', {})) as Model).epics.map((e) => e.id), [EPIC])
  await w.deactivate()
})

test('a switch while the first focus read is in flight still gets its refresh', async () => {
  // The worker's first read gets the old workspace and waits on the list; the switch lands while it waits.
  const old = { workspaceId: 'repo1::/w/other', branch: 'other', displayName: 'other', terminals: [] }
  let current: unknown = old
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  let first = true
  const list = async () => {
    if (first) {
      first = false
      await held
    }
    return sshWorkspace['workspace.list']
  }
  const cli = fakeCli(runIn('env_dev'))
  let app: { stop(): void } | undefined
  const module = {
    default: (orca: Parameters<typeof start>[0]) => {
      app = start(orca, { cli, now: () => NOW, isHere: (path) => path.startsWith('/repo/') })
    },
    deactivate: () => app?.stop()
  }
  const w = await mountWorker(module as never, {
    host: mockHost({ results: { 'workspace.readContext': () => current, 'workspace.list': list } }),
    events: ['agent.status.changed', 'workspace.changed']
  })
  for (let i = 0; i < 100 && first; i++) await new Promise((r) => setTimeout(r, 10))
  assert.equal(first, false, 'the first read is waiting on the list')
  current = sshWorkspace['workspace.readContext']
  // `emit` waits for the worker's host calls too, so the held list is released while it runs.
  const emitted = w.emit('workspace.changed', { context: sshWorkspace['workspace.readContext'] })
  await new Promise((r) => setTimeout(r, 10))
  release()
  await emitted
  const shown = await postedWhen(w as never, (m) => m.epics.some((e) => e.id === EPIC))
  assert.equal(ticketOf(shown).state, 'Needs you')
  await w.deactivate()
})

const unreachable = { ok: false, error: { message: 'Could not connect to the remote Orca runtime at ws://127.0.0.1:4000: the host did not answer' } }
/** An answer that waits for `open()`. */
function gated() {
  let open!: () => void
  const gate = new Promise<void>((r) => (open = r))
  return { open, after: (value: (args: string[]) => unknown) => async (args: string[]) => (await gate, value(args)) }
}
const startedIn = (env: string) => ({ [SHOP]: { startedAt: '2026-12-06T01:30:00.000Z', startedBy: 'start-epic', environment: env } })
const listsOf = (cli: { calls: string[][] }, env: string) => cli.calls.filter((c) => c[1] === 'worktree' && c[2] === 'list' && envOf(c) === env).length

test('a saved environment slower than the wait does not hold up the refresh, its read is not asked twice, and its late answer is posted when it lands', async () => {
  const { open, after } = gated()
  const answers = jiraLinked({}, shopIn('env_slow'))
  const list = answers['orca worktree list'] as unknown as (args: string[]) => unknown
  let t = NOW
  const { w, cli, model } = await mount(
    { ...answers, 'orca worktree list': (args: string[]) => (envOf(args) === 'env_slow' ? after(list)(args) : list(args)) },
    { storage: { environments: ['env_slow'], epics: startedIn('env_slow') } },
    () => t,
    { softMs: 20 }
  )
  assert.ok(!model.epics.some((e) => e.id === SHOP), 'posted before the slow host answered')
  await statusEvent(w)
  assert.equal(listsOf(cli, 'env_slow'), 1, 'one read out per host')
  // Its link is checked once the GitHub wait is over.
  t += GITHUB_MS
  open()
  const shown = await postedWhen(w, (m) => m.epics.some((e) => e.id === SHOP && e.tickets.length === 3))
  assert.equal(shown.epics.find((e) => e.id === SHOP)!.readError, null)
  assert.equal(listsOf(cli, 'env_slow'), 1, 'the refresh it started took the answer instead of asking again')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a late answer that lands after a workspace switch never posts the old workspace\'s work', async () => {
  const { open, after } = gated()
  const answers = jiraLinked({}, shopIn('env_slow'))
  const list = answers['orca worktree list'] as unknown as (args: string[]) => unknown
  let t = NOW
  const { w } = await mount(
    { ...answers, 'orca worktree list': (args: string[]) => (envOf(args) === 'env_slow' ? after(list)(args) : list(args)) },
    { storage: { environments: ['env_slow'], epics: startedIn('env_slow') } },
    () => t,
    { softMs: 20 }
  )
  await switchTo(w, 'repo1::/w/other')
  const since = w.posts.length
  t += GITHUB_MS
  open()
  await statusEvent(w)
  await statusEvent(w)
  assert.ok(w.posts.slice(since).every((p) => !(p.payload as Model).epics?.some((e) => e.id === SHOP)))
  await switchTo(w, SPIKE, SPIKE_PATH)
  await postedWhen(w, (m) => m.epics.some((e) => e.id === SHOP))
  await w.deactivate()
})

test('a host that never answers is asked once, not once per refresh, and holds up no refresh', async () => {
  const answers = jiraLinked({}, shopIn('env_hung'))
  const list = answers['orca worktree list'] as unknown as (args: string[]) => unknown
  const hang = (value: unknown) => (args: string[]) => (envOf(args) === 'env_hung' ? new Promise(() => {}) : typeof value === 'function' ? value(args) : value)
  const { w, cli } = await mount(
    { ...answers, 'orca worktree list': hang(list), 'orca orchestration run-list': hang(noRuns) },
    { storage: { environments: ['env_hung'], epics: startedIn('env_hung') } },
    () => NOW,
    { softMs: 20 }
  )
  const runLists = () => cli.calls.filter((c) => c[2] === 'run-list' && envOf(c) === 'env_hung').length
  for (let i = 0; i < 3; i++) await statusEvent(w)
  assert.equal(listsOf(cli, 'env_hung'), 1)
  assert.equal(runLists(), 1)
  await w.deactivate()
})

test('the back-off starts over at 60 s once the host answers again', async () => {
  let t = NOW
  let up = false
  const answers = jiraLinked({}, shopIn('env_x'))
  const list = answers['orca worktree list'] as unknown as (args: string[]) => unknown
  const { w } = await mount(
    { ...answers, 'orca worktree list': (args: string[]) => (!up && envOf(args) === 'env_x' ? unreachable : list(args)), 'orca orchestration run-list': (args: string[]) => (!up && envOf(args) === 'env_x' ? unreachable : noRuns) },
    { storage: { environments: ['env_x'], epics: startedIn('env_x') } },
    () => t
  )
  const sixty = () => w.logs.filter((l) => l.includes('env_x') && l.endsWith('skipped for 60 s')).length
  assert.equal(sixty(), 1)
  up = true
  t += BACKOFF_MS
  // The first refresh asks without waiting; the one its answer starts takes it.
  await statusEvent(w)
  await postedWhen(w, (m) => m.epics.some((e) => e.id === SHOP && e.tickets.length === 3))
  up = false
  t += 1
  await statusEvent(w)
  await statusEvent(w)
  assert.equal(sixty(), 2)
  assert.ok(!w.logs.some((l) => l.includes('env_x') && l.endsWith('skipped for 120 s')))
  await w.deactivate()
})

test('a link check through a runtime that cannot connect holds up no refresh, puts the runtime in back-off, and is not asked through it again', async () => {
  const { open, after } = gated()
  const answers = jiraLinked({}, shopIn('env_x'))
  const issue = (answers as Record<string, unknown>)['orca jira issue'] as (args: string[]) => unknown
  const { w, cli } = await mount(
    // The CLI exits non-zero on this error, so it arrives as a rejection.
    { ...answers, 'orca jira issue': (args: string[]) => (envOf(args) === 'env_x' ? after(throws(new CliError('failed', unreachable.error.message)))(args) : issue(args)) },
    { storage: { environments: ['env_x'] } },
    () => NOW,
    { softMs: 20 }
  )
  const jira = () => cli.calls.filter((c) => c[1] === 'jira' && envOf(c) === 'env_x').length
  await statusEvent(w)
  const asked = jira()
  assert.ok(asked > 0)
  open()
  await statusEvent(w)
  await statusEvent(w)
  assert.equal(jira(), asked, 'no check starts while one is out, and none through a runtime in back-off')
  assert.ok(w.logs.some((l) => l.includes('env_x') && l.includes('Could not connect') && l.endsWith('skipped for 60 s')))
  await w.deactivate()
})

test('a failed PR read under a Jira epic is logged once with the remote command that failed', async () => {
  const devpod = new CliError('failed', 'devbox: 01:37:24 fatal unexpected end of JSON input', { command: 'gh pr list' })
  const { w } = await mount(jiraLinked({}, { 'gh pr list': throws(devpod) }))
  await statusEvent(w)
  assert.equal(w.logs.filter((l) => l === 'jira SHOP-40 (gh pr list): devbox: 01:37:24 fatal unexpected end of JSON input').length, 1)
  await w.deactivate()
})

test('an epic read through a slow environment holds up no refresh, is not started again while out, and is posted when it lands', async () => {
  const { open, after } = gated()
  const answers = jiraLinked({}, shopIn('env_j'))
  const search = (answers as Record<string, unknown>)['orca jira search']
  let t = NOW
  const { w, cli } = await mount(
    { ...answers, 'orca jira search': (args: string[]) => (envOf(args) === 'env_j' ? after(() => search)(args) : search) },
    { storage: { environments: ['env_j'], epics: startedIn('env_j') } },
    () => t,
    { softMs: 20 }
  )
  const searches = () => cli.calls.filter((c) => c[2] === 'search' && envOf(c) === 'env_j').length
  t += GITHUB_MS
  await statusEvent(w)
  t += GITHUB_MS
  await statusEvent(w)
  assert.equal(searches(), 1)
  open()
  await postedWhen(w, (m) => m.epics.some((e) => e.id === SHOP && e.tickets.length === 3))
  await w.deactivate()
})

test('a Jira read through an environment that only ran long puts it in no back-off: its lists are asked on the next refresh', async () => {
  const answers = jiraLinked({}, shopIn('env_x'))
  const { w, cli } = await mount(
    { ...answers, 'orca jira issue': throws(new CliError('failed', 'orca timed out')) },
    { storage: { environments: ['env_x'], epics: startedIn('env_x') } }
  )
  const before = listsOf(cli, 'env_x')
  await statusEvent(w)
  assert.equal(listsOf(cli, 'env_x'), before + 1)
  assert.ok(!w.logs.some((l) => l.includes('skipped for')))
  await w.deactivate()
})

test('a list read still out when a sweep reads the host anew never replaces the newer list when it lands', async () => {
  let t = NOW
  let lists = 0
  const { open, after } = gated()
  const linked = { ok: true, result: { worktrees: [{ ...FOCUSED, path: '/w/shop', projectId: 'github:acme/shop', linkedItems: [jiraLink] }] } }
  const answers = jiraLinked({}, shopIn('env_s'))
  const list = answers['orca worktree list'] as unknown as (args: string[]) => unknown
  const { w } = await mount(
    {
      ...answers,
      // The first read through env_s is slow and older: it links nothing. Every later one links SHOP-40.
      'orca worktree list': (args: string[]) => (envOf(args) !== 'env_s' ? list(args) : ++lists === 1 ? after(() => noWorktrees)(args) : linked)
    },
    { storage: { environments: ['env_s'], epics: { 'GONE-1': { startedAt: '2026-12-06T01:30:00.000Z', startedBy: 'start-epic', environment: 'env_s' } } } },
    () => t,
    { softMs: 20 }
  )
  // Removing the only epic that tracked env_s leaves it to the sweep, which reads it anew.
  await w.request('epic.remove', { epicId: 'GONE-1' })
  t += SWEEP_MS
  await statusEvent(w)
  await postedWhen(w, (m) => m.epics.some((e) => e.id === SHOP))
  open()
  await new Promise((r) => setTimeout(r, 20))
  await statusEvent(w)
  assert.ok(lastPosted(w).epics.some((e) => e.id === SHOP), 'the late, older list did not replace the newer one')
  await w.deactivate()
})

test('a host whose back-off has ended is probed when a workspace is located, not skipped until it answers a list', async () => {
  let t = NOW
  const answers = jiraLinked({}, shopIn('env_x'))
  const list = answers['orca worktree list'] as unknown as (args: string[]) => unknown
  let up = false
  const { w, cli } = await mount(
    {
      ...answers,
      'orca worktree list': (args: string[]) => (!up && envOf(args) === 'env_x' ? unreachable : list(args)),
      'orca orchestration run-list': (args: string[]) => (!up && envOf(args) === 'env_x' ? unreachable : noRuns),
      'orca environment list': { ok: true, result: { environments: [{ id: 'env_x' }] } },
      'orca worktree show': (args: string[]) => (envOf(args) === 'env_x' ? { ok: true, result: { worktree: { projectId: 'github:acme/shop' } } } : { ok: false, error: { message: 'selector_not_found' } })
    },
    { storage: { environments: ['env_x'], epics: startedIn('env_x') } },
    () => t
  )
  assert.ok(w.logs.some((l) => l.includes('env_x') && l.endsWith('skipped for 60 s')))
  up = true
  t += BACKOFF_MS
  const before = cli.calls.length
  w.host.respond('workspace.readContext', focusOn('repo2::/w/far', '/w/far', 'ssh:far')['workspace.readContext'])
  w.host.respond('workspace.list', focusOn('repo2::/w/far', '/w/far', 'ssh:far')['workspace.list'])
  await w.emit('workspace.changed', { context: { workspaceId: 'repo2::/w/far', branch: 'main', displayName: 'repo', terminals: [] } })
  await statusEvent(w)
  assert.ok(cli.calls.slice(before).some((c) => c[1] === 'worktree' && c[2] === 'show' && envOf(c) === 'env_x'))
  await w.deactivate()
})
