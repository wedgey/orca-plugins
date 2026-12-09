import { assert, test } from 'orca/testing'
import { homesOf, isFocus, owned, resolved, sameIdentity, type Focus, type Tree } from './focus'
import type { OrcaRunState } from './orca'

const LOCAL: Focus = { workspaceId: 'repo1::/w/app', rowId: 'repo1::/w/app', path: '/w/app', env: null }
const SSH: Focus = { workspaceId: 'identity:ssh:devbox/acme/app/main', rowId: 'wt_ssh', path: '/workspace/app', env: 'env_dev' }

const state = (id: string, over: Partial<OrcaRunState> = {}): OrcaRunState => ({
  run: { id, objective: '', coordinator: 'term_c', createdAt: '2026-12-09T00:00:00.000Z' },
  tasks: [],
  workers: [],
  dispatches: {},
  asks: [],
  terminals: {},
  ...over
})
const pane = (worktreeId: string | null, path: string | null) => ({ paneKey: null, worktreeId, path, branch: null, agent: null })
const none = { runs: new Map<string, OrcaRunState>(), trees: new Map<string | null, Tree[]>(), starts: [] as [string, string | undefined][], lineage: new Map<string, { epic: string }>(), homes: new Map() }
const ids = (s: Set<string>) => [...s].sort()

test('nothing is owned when nothing is focused', () => {
  const trees = new Map([[null, [{ id: 'repo1::/w/app', path: '/w/app', parent: null, run: null, epics: ['acme/app#99'] }]]])
  assert.deepEqual(ids(owned(null, { ...none, trees })), [])
})

test('by link: the focused worktree\'s epic, matched by id or by folder in its environment', () => {
  const trees = new Map<string | null, Tree[]>([
    [null, [{ id: 'repo1::/w/app', path: '/w/app', parent: null, run: null, epics: ['acme/app#99'] }, { id: 'repo1::/w/other', path: '/w/other', parent: null, run: null, epics: ['acme/app#7'] }]],
    ['env_dev', [{ id: 'devrepo::/workspace/app', path: '/workspace/app', parent: null, run: null, epics: ['SHOP-40'] }]]
  ])
  assert.deepEqual(ids(owned(LOCAL, { ...none, trees })), ['acme/app#99'])
  assert.deepEqual(ids(owned(SSH, { ...none, trees })), ['SHOP-40'])
})

test('a folder alone never matches in another environment, or while the focus\'s environment is not known', () => {
  assert.equal(isFocus(SSH, null, 'x', '/workspace/app'), false)
  assert.equal(isFocus({ ...SSH, env: undefined }, 'env_dev', 'x', '/workspace/app'), false)
  assert.equal(isFocus({ ...SSH, env: undefined }, 'env_dev', 'wt_ssh', null), true)
})

test('by lineage: a lane worktree shows the epic its parent links, or the epic its run is tied to or is', () => {
  const parent = { id: 'repo1::/w/shop', path: '/w/shop', parent: null, run: null, epics: ['SHOP-40'] }
  const lane = (n: number, run: string | null, from: string | null) => ({ id: `repo1::/w/shop-${n}`, path: `/w/shop-${n}`, parent: from, run })
  const trees = new Map<string | null, Tree[]>([['env_dev', [parent, lane(1, null, parent.id), lane(2, 'run_tied', 'repo1::/w/main'), lane(3, 'run_named', null)]]])
  const lineage = new Map([['env_dev|run_tied', { epic: 'SHOP-50' }]])
  const runs = new Map([['acme/app#99', state('run_named', { environment: 'env_dev' })]])
  const at = (n: number): Focus => ({ workspaceId: `repo1::/w/shop-${n}`, rowId: `repo1::/w/shop-${n}`, path: null })
  assert.deepEqual(ids(owned(at(1), { ...none, trees, lineage, runs })), ['SHOP-40'])
  assert.deepEqual(ids(owned(at(2), { ...none, trees, lineage, runs })), ['SHOP-50'])
  assert.deepEqual(ids(owned(at(3), { ...none, trees, lineage, runs })), ['acme/app#99'])
})

test('by run terminal: a run whose coordinator or a lane terminal is in the focused workspace', () => {
  const runs = new Map([
    ['acme/app#3', state('run_issue', { panes: { term_c: pane('repo1::/w/app', '/w/app') } })],
    ['acme/app#99', state('run_epic', { run: { id: 'run_epic', objective: '', coordinator: 'term_o', createdAt: '' }, workers: [{ dispatchId: 'd', taskId: 't', live: true, attention: [], terminal: 'term_l' }], panes: { term_o: pane('repo1::/w/main', '/w/main'), term_l: pane('repo1::/w/app', '/w/app') } })],
    ['task:run_far', state('run_far', { panes: { term_c: pane('repo1::/w/far', '/w/far') } })],
    ['acme/app#5', state('run_ssh', { environment: 'env_dev', panes: { term_c: pane('devrepo::/workspace/app', '/workspace/app') } })]
  ])
  assert.deepEqual(ids(owned(LOCAL, { ...none, runs, homes: homesOf(runs) })), ['acme/app#3', 'acme/app#99'])
  assert.deepEqual(ids(owned(SSH, { ...none, runs, homes: homesOf(runs) })), ['acme/app#5'])
})

test('by Start: what was started from the focused workspace, by its context or row id', () => {
  const starts: [string, string | undefined][] = [['acme/app#99', LOCAL.workspaceId], ['task:run_t', 'wt_ssh'], ['acme/app#7', 'elsewhere'], ['acme/app#8', undefined]]
  assert.deepEqual(ids(owned(LOCAL, { ...none, starts })), ['acme/app#99'])
  assert.deepEqual(ids(owned(SSH, { ...none, starts })), ['task:run_t'])
})

const UUID = '0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e'
/** As this computer names a worktree on an SSH host: `identity:` and the host's key, whose host part the host itself calls `local`. */
const ID: Focus = { workspaceId: `identity:wt2:ssh-devbox:${UUID}`, rowId: `identity:wt2:ssh-devbox:${UUID}`, path: null }
const held = (over: Partial<Tree> = {}): Tree => ({ id: 'devrepo::/workspace/app', path: '/workspace/app', parent: null, run: null, identity: `wt2:local:${UUID}`, instanceId: UUID, ...over })

test('by identity: an identity: focus is its worktree by key, by address, or by instance id whatever the host part', () => {
  assert.equal(sameIdentity(`identity:wt2:local:${UUID}`, held()), true)
  assert.equal(sameIdentity('identity:wt2:x:y', held({ address: 'identity:wt2:x:y' })), true)
  assert.equal(sameIdentity(ID.workspaceId, held()), true)
  assert.equal(sameIdentity(ID.workspaceId, held({ identity: null })), true)
})

test('by identity: another instance id, a row with none, or a plain id never matches', () => {
  assert.equal(sameIdentity('identity:wt2:ssh-devbox:9f8e7d6c-0000-4000-8000-000000000000', held()), false)
  assert.equal(sameIdentity(ID.workspaceId, held({ identity: null, instanceId: null })), false)
  assert.equal(sameIdentity(UUID, held()), false)
  assert.equal(sameIdentity(`repo1::${UUID}`, held()), false)
})

test('by identity: the focus learns its row\'s folder and environment, and keeps an environment a lookup gave', () => {
  const trees = new Map<string | null, Tree[]>([[null, []], ['env_dev', [held()]]])
  assert.deepEqual(resolved(ID, trees), { ...ID, path: '/workspace/app', env: 'env_dev' })
  assert.deepEqual(resolved({ ...ID, env: 'env_other' }, trees), { ...ID, path: '/workspace/app', env: 'env_other' })
  assert.deepEqual(resolved({ ...ID, workspaceId: 'identity:wt2:ssh-devbox:other' }, trees).env, undefined)
})

test('by identity: the linked epic, a lane\'s parent epic, and the run whose terminal is in the row\'s folder', () => {
  const lane = held({ id: 'devrepo::/workspace/app-1', path: '/workspace/app-1', parent: 'devrepo::/workspace/main', identity: `wt2:local:${UUID}` })
  const parent = { id: 'devrepo::/workspace/main', path: '/workspace/main', parent: null, run: null, epics: ['SHOP-40'], instanceId: 'aaaaaaaa-0000-4000-8000-000000000000' }
  assert.deepEqual(ids(owned(ID, { ...none, trees: new Map([['env_dev', [held({ epics: ['SHOP-41'] })]]]) })), ['SHOP-41'])
  assert.deepEqual(ids(owned(ID, { ...none, trees: new Map([['env_dev', [parent, lane]]]) })), ['SHOP-40'])
  const runs = new Map([['acme/app#5', state('run_ssh', { environment: 'env_dev', panes: { term_c: pane('devrepo::/workspace/app', '/workspace/app') } })], ['acme/app#6', state('run_here', { panes: { term_c: pane('repo1::/workspace/app', '/workspace/app') } })]])
  assert.deepEqual(ids(owned(ID, { ...none, runs, homes: homesOf(runs), trees: new Map([['env_dev', [held({ id: 'other' })]]]) })), ['acme/app#5'])
})
