import { assert, test } from 'orca/testing'
import { homesOf, isFocus, owned, type Focus, type Tree } from './focus'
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
