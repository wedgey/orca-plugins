import { assert, test } from 'orca/testing'
import type { TrackerTicket } from './github'
import { fakeCli, fixture } from './fixtures'
import { familyOf, readSpaces, ticketFor, topAgent, workspaceOf } from './spaces'

const ticket = (number: number, prs: { number: number; branch: string }[] = [], id = `acme/app#${number}`) => ({ id, number, prs }) as unknown as TrackerTicket
const tickets = [ticket(1191), ticket(1192, [{ number: 1236, branch: 'wedgey/store-all' }]), ticket(1200)]
const space = (over: object = {}) => ({ linked: [], branch: null, pr: null, ...over }) as Parameters<typeof ticketFor>[0]
const pr = (number: number, title: string) => ({ number, title })
const read = () => readSpaces(fakeCli({ 'orca worktree ps --limit 1000': fixture('orca-worktree-ps.json') }), null)

test('a workspace finds its ticket by its link, then its Orca task, then its PR, then its branch', () => {
  assert.equal(ticketFor(space({ linked: [1200], branch: 'fix/1191' }), tickets, '1192: store all')?.number, 1200, 'the link wins')
  assert.equal(ticketFor(space({ branch: 'fix/1191' }), tickets, '1192: store all content')?.number, 1192, 'a title without # counts')
  assert.equal(ticketFor(space({ pr: pr(1236, 'Store it') }), tickets)?.number, 1192, 'the PR that closes it')
  assert.equal(ticketFor(space({ branch: 'wedgey/store-all' }), tickets)?.number, 1192, "that PR's branch")
  assert.equal(ticketFor(space({ branch: 'wedgey/obs-1191' }), tickets)?.number, 1191)
  assert.equal(ticketFor(space({ pr: pr(9, 'fix: the legal page (#1191)') }), tickets)?.number, 1191)
})

test('a number that is not one ticket of the epic joins nothing', () => {
  assert.equal(ticketFor(space({ branch: 'gate-1231' }), tickets), null, 'a PR number')
  assert.equal(ticketFor(space({ branch: 'release-1.1191.0' }), tickets), null, 'a version')
  assert.equal(ticketFor(space({ branch: 'fix/11920' }), tickets), null, 'part of a longer number')
  assert.equal(ticketFor(space(), tickets, 'Rebase #1191 and #1192'), null, 'two tickets, neither first')
  assert.equal(ticketFor(space(), tickets, '#1191 then #1192')?.number, 1191, 'the one it starts with')
})

test('a Jira ticket joins by its key', () => {
  const jira = [ticket(41, [], 'SHOP-41'), ticket(42, [], 'SHOP-42')]
  assert.equal(ticketFor(space({ linked: ['shop-42'] }), jira)?.id, 'SHOP-42')
  assert.equal(ticketFor(space({ branch: 'feat/SHOP-41-login' }), jira)?.id, 'SHOP-41')
})

test('worktree ps: the title is the work, never Orca’s own prompt; the step is what the session says it does', async () => {
  const [epic, one, side, spur, other] = await read()
  assert.deepEqual([epic, one, spur].map((s) => s.agents[0].title), ['Run the epic', 'PR #77 review: 12 fixes', 'Compare the two layouts'])
  assert.deepEqual([epic, one, spur].map((s) => s.agents[0].step), [null, 'Running the e2e spec', 'Read'])
  assert.deepEqual([epic, one, other].map((s) => s.agents[0].state), ['Idle', 'Working', 'Needs you'])
  assert.equal(epic.branch, null, 'a detached head')
  assert.deepEqual(side.pr?.checks, { done: 4, total: 4, failing: 0, running: false })
  const card = workspaceOf(spur, true, null)
  assert.equal(card.title, 'Compare the two layouts')
  assert.ok(!('terminal' in card.agent!), 'no terminal handle reaches the panel')
})

test('worktree ps: a PR Orca has not read, a dead terminal and an archived workspace are left out; any task manager names its ticket', async () => {
  const ps = fixture('orca-worktree-ps.json')
  const [a, b, c] = ps.result.worktrees
  a.linkedPR = { number: 5, state: 'unknown' }
  a.agents[0].hasLivePty = false
  b.isArchived = true
  c.linkedLinearIssue = 'STA-335'
  const rows = await readSpaces(fakeCli({ 'orca worktree ps': ps }), 'env1')
  assert.deepEqual(rows.map((r) => r.name), ['epic', 'side', 'spur', 'other'])
  assert.equal(rows[0].pr, null)
  assert.deepEqual(rows[0].agents, [])
  assert.deepEqual(rows[1].issue, { label: 'STA-335', title: null, url: null })
})

test('the agent that needs you speaks for a workspace, then one that works, then the last to stop', async () => {
  const [epic, one, , , other] = await read()
  assert.equal(topAgent([...epic.agents, ...one.agents, ...other.agents])?.state, 'Needs you')
  assert.equal(topAgent([...epic.agents, ...one.agents])?.state, 'Working')
  assert.equal(topAgent([]), null)
})

test('the family of a focus is the workspace and those made from it, at any depth', async () => {
  const rows = await read()
  rows[3].parent = rows[1].id
  const all = new Map([[null, rows]])
  const names = (workspaceId: string) => familyOf({ workspaceId, rowId: workspaceId, path: null }, all).map((s) => s.name)
  assert.deepEqual(names('r1::/work/epic'), ['epic', 'lane-one', 'side', 'spur'])
  assert.deepEqual(names('identity:wt2:ssh-host:i-one'), ['lane-one', 'spur'])
  assert.deepEqual(names('nowhere'), [])
  assert.deepEqual(familyOf(null, all), [])
  rows[0].parent = rows[3].id
  assert.equal(names('r1::/work/epic').length, 4, 'a loop of parents ends')
})
