import { assert, test } from 'orca/testing'
import { CliError } from './cli'
import { fakeCli, fixture } from './fixtures'
import { listPrHeads, prsQuery, readPrs } from './github'
import { isJiraKey, jiraEpic, keepSubtasks, keyIn, numberIn, parseJiraUrl, prMatches, withPrs } from './jira'

test('a Jira key is told apart from GitHub and task ids', () => {
  assert.equal(isJiraKey('SHOP-40'), true)
  assert.equal(isJiraKey('acme/shop#40'), false)
  assert.equal(isJiraKey('task:run_1'), false)
  assert.equal(isJiraKey('shop-40'), false)
})

test('a Jira browse link parses to its key; a bare key or another link does not', () => {
  assert.deepEqual(parseJiraUrl('https://example.atlassian.net/browse/SHOP-40'), { id: 'SHOP-40', url: 'https://example.atlassian.net/browse/SHOP-40' })
  assert.deepEqual(parseJiraUrl('https://example.atlassian.net/browse/SHOP-40?focused=1'), { id: 'SHOP-40', url: 'https://example.atlassian.net/browse/SHOP-40' })
  assert.equal(parseJiraUrl('SHOP-40'), null)
  assert.equal(parseJiraUrl('CPDI-7139'), null)
  assert.equal(parseJiraUrl('https://github.com/acme/shop/issues/4'), null)
})

test('a key matches only as a whole token, in any case', () => {
  assert.equal(keyIn('CPDI-7363', 'feat/cpdi-7363-login'), true)
  assert.equal(keyIn('CPDI-7363', 'CPDI-7363: login'), true)
  assert.equal(keyIn('CPDI-7363', 'cpdi-7363_fix'), true)
  assert.equal(keyIn('CPDI-736', 'feat/cpdi-7363-login'), false)
  assert.equal(keyIn('CPDI-736', 'XCPDI-736'), false)
})

test('recorded shape: the epic, its children with their Jira states, read through orca', async () => {
  const cli = fakeCli({ 'orca jira issue': fixture('orca-jira-issue-epic.json'), 'orca jira search': fixture('orca-jira-search-children.json') })
  const epic = (await jiraEpic(cli, 'SHOP-40'))!
  assert.deepEqual(cli.calls, [
    ['orca', 'jira', 'issue', 'SHOP-40', '--json'],
    ['orca', 'jira', 'search', 'parent = SHOP-40', '--limit', '100', '--json'],
    ['orca', 'jira', 'search', 'parent in (SHOP-41, SHOP-42, SHOP-43)', '--limit', '100', '--json']
  ])
  assert.equal(epic.id, 'SHOP-40')
  assert.equal(epic.kind, 'jira')
  assert.equal(epic.url, 'https://example.atlassian.net/browse/SHOP-40')
  assert.deepEqual(
    epic.tickets.map((t) => [t.id, t.number, t.status, t.open]),
    [['SHOP-41', 41, 'In Progress', true], ['SHOP-42', 42, 'To Do', true], ['SHOP-43', 43, 'Done', false]]
  )
  assert.deepEqual(epic.tickets[0].blockers, [])
  assert.deepEqual(epic.tickets[0].prs, [])
})

test('a linked issue that is not an Epic counts only when it has children', async () => {
  const story = { ok: true, result: { ...fixture('orca-jira-issue-epic.json').result, issueType: { name: 'Story' } } }
  const none = { ok: true, result: [] }
  assert.equal(await jiraEpic(fakeCli({ 'orca jira issue': story, 'orca jira search': none }), 'SHOP-40'), null)
  assert.equal((await jiraEpic(fakeCli({ 'orca jira issue': story, 'orca jira search': fixture('orca-jira-search-children.json') }), 'SHOP-40'))!.tickets.length, 3)
  assert.equal((await jiraEpic(fakeCli({ 'orca jira issue': fixture('orca-jira-issue-epic.json'), 'orca jira search': none }), 'SHOP-40'))!.tickets.length, 0)
})

test('a Jira failure carries Jira as its source', async () => {
  const cli = fakeCli({ 'orca jira issue': { ok: false, error: { message: 'Jira is not connected' } }, 'orca jira search': { ok: true, result: [] } })
  const e = await jiraEpic(cli, 'SHOP-40').catch((x) => x)
  assert.equal(e.message, 'Jira is not connected')
  assert.equal(e.source, 'jira')
  const thrown = fakeCli({ 'orca jira issue': () => Promise.reject(new CliError('rate_limited', 'rate limit')), 'orca jira search': { ok: true, result: [] } })
  const r = await jiraEpic(thrown, 'SHOP-40').catch((x) => x)
  assert.equal(r.code, 'rate_limited')
  assert.equal(r.source, 'jira')
})

test('gh pr list: the newest 200 PRs of a repo, cheap fields only', async () => {
  const cli = fakeCli({ 'gh pr list': fixture('gh-pr-list.json') })
  const heads = await listPrHeads(cli, 'acme/shop')
  assert.deepEqual(cli.calls[0], ['gh', 'pr', 'list', '--repo', 'acme/shop', '--state', 'all', '--limit', '200', '--json', 'number,title,headRefName,createdAt'])
  assert.deepEqual(heads[0], { number: 71, title: 'Coupon field', branch: 'feat/shop-41-coupon-field', createdAt: '2026-12-08T10:00:00Z' })
})

test('readPrs: state, checks, review and the Reviewer line of the given PRs, in one aliased query', async () => {
  const cli = fakeCli({ 'gh api graphql': fixture('gh-prs-by-number.json') })
  const heads = (await listPrHeads(fakeCli({ 'gh pr list': fixture('gh-pr-list.json') }), 'acme/shop')).slice(0, 2)
  const [p71, p70] = await readPrs(cli, 'acme/shop', heads)
  assert.equal(cli.calls.length, 1)
  assert.deepEqual(cli.calls[0].slice(0, 4), ['gh', 'api', 'graphql', '-f'])
  assert.equal(cli.calls[0][4], `query=${prsQuery([71, 70])}`)
  assert.ok(prsQuery([71, 70]).includes('p71: pullRequest(number: 71)'))
  assert.deepEqual(cli.calls[0].slice(5), ['-f', 'owner=acme', '-f', 'repo=shop'])
  assert.deepEqual(p71, { number: 71, url: 'https://github.com/acme/shop/pull/71', state: 'Open', checks: { done: 2, total: 3, failing: 0, running: true }, review: null, createdAt: '2026-12-08T10:00:00Z', branch: 'feat/shop-41-coupon-field', verdict: { state: 'changes requested', findings: 2 }, title: 'Coupon field' })
  assert.equal(p70.state, 'Merged')
  assert.equal(p70.review, 'Approved')
  assert.equal(p70.title, 'SHOP-41: coupon model')
})

test('readPrs: a PR GitHub no longer has drops; errors throw; 60 PRs read in batches of 25', async () => {
  const head = (n: number) => ({ number: n, title: 't', branch: 'b', createdAt: '2026-01-01T00:00:00Z' })
  assert.deepEqual(await readPrs(fakeCli({ 'gh api graphql': { data: { repository: { p5: null } } } }), 'acme/shop', [head(5)]), [])
  await assert.rejects(readPrs(fakeCli({ 'gh api graphql': { errors: [{ message: 'Bad query' }] } }), 'acme/shop', [head(5)]), /Bad query/)
  const cli = fakeCli({ 'gh api graphql': { data: { repository: {} } } })
  await readPrs(cli, 'acme/shop', Array.from({ length: 60 }, (_, i) => head(i + 1)))
  assert.equal(cli.calls.length, 3)
})

test('withPrs: a ticket gets the PRs naming its key in the branch or title, newest first; SHOP-410 is not SHOP-41', async () => {
  const cli = fakeCli({ 'orca jira issue': fixture('orca-jira-issue-epic.json'), 'orca jira search': fixture('orca-jira-search-children.json'), 'gh api graphql': fixture('gh-prs-by-number.json') })
  const heads = await listPrHeads(fakeCli({ 'gh pr list': fixture('gh-pr-list.json') }), 'acme/shop')
  const epic = withPrs((await jiraEpic(cli, 'SHOP-40'))!, (await readPrs(cli, 'acme/shop', heads.slice(0, 2))).reverse())
  assert.deepEqual(epic.tickets[0].prs.map((p) => p.number), [71, 70])
  assert.deepEqual(epic.tickets[0].prs[0].branch, 'feat/shop-41-coupon-field')
  assert.deepEqual(epic.tickets[1].prs, [])
  assert.equal('title' in epic.tickets[0].prs[0], false, 'the title is only for the match')
  assert.equal(prMatches('SHOP-41', heads[2]), false)
})

test('withPrs: a branch with only the bare number matches its ticket; a title with only the bare number does not', async () => {
  const cli = fakeCli({ 'orca jira issue': fixture('orca-jira-issue-epic.json'), 'orca jira search': fixture('orca-jira-search-children.json') })
  const base = (await jiraEpic(cli, 'SHOP-40'))!
  const pr = (number: number, branch: string, title: string) => ({ number, url: `u${number}`, state: 'Open' as const, checks: { done: 0, total: 0, failing: 0, running: false }, review: null, createdAt: `2026-12-0${number}T00:00:00Z`, branch, verdict: null, title })
  const epic = withPrs(base, [pr(1, 'feat/42-tax-line', 'Tax line'), pr(2, 'feat/142-x', 'Fix 42'), pr(3, 'fix/420', 'x')])
  assert.deepEqual(epic.tickets[1].prs.map((p) => p.number), [1])
  assert.deepEqual(epic.tickets[0].prs, [])
})

test('a done ticket whose status says it was not done is canceled; Done, Closed and an open cancel status are not', async () => {
  const child = (n: number, name: string, categoryKey: string) => ({ key: `SHOP-${n}`, title: `T${n}`, url: `https://example.atlassian.net/browse/SHOP-${n}`, status: { name, categoryKey } })
  const rows = [
    child(51, 'Closed - Canceled', 'done'), child(52, 'Cancelled', 'done'), child(53, "Won't Do", 'done'), child(54, 'WON’T FIX', 'done'),
    child(55, 'Declined', 'done'), child(56, 'Rejected', 'done'), child(57, 'Duplicate', 'done'), child(58, 'Obsolete', 'done'),
    child(59, 'Done', 'done'), child(60, 'Closed', 'done'), child(61, 'Cancel requested', 'indeterminate')
  ]
  const cli = fakeCli({ 'orca jira issue': fixture('orca-jira-issue-epic.json'), 'orca jira search': { ok: true, result: rows } })
  const epic = (await jiraEpic(cli, 'SHOP-40'))!
  assert.deepEqual(epic.tickets.map((t) => [t.id, t.open, t.canceled]), [
    ['SHOP-51', false, true], ['SHOP-52', false, true], ['SHOP-53', false, true], ['SHOP-54', false, true],
    ['SHOP-55', false, true], ['SHOP-56', false, true], ['SHOP-57', false, true], ['SHOP-58', false, true],
    ['SHOP-59', false, false], ['SHOP-60', false, false], ['SHOP-61', true, false]
  ])
})

const jiraSub = (n: number, parent: string, name: string, categoryKey: string) => ({ key: `SHOP-${n}`, title: `Part ${n}`, url: `https://example.atlassian.net/browse/SHOP-${n}`, issueType: { name: 'Sub-task' }, status: { name, categoryKey }, parent: { key: parent } })

test("subtasks: one search reads every ticket's, each under its own parent", async () => {
  const cli = fakeCli({
    'orca jira issue': fixture('orca-jira-issue-epic.json'),
    'orca jira search parent in': { ok: true, result: [jiraSub(51, 'SHOP-41', 'Done', 'done'), jiraSub(52, 'SHOP-41', 'In Progress', 'indeterminate'), jiraSub(53, 'SHOP-42', 'To Do', 'new')] },
    'orca jira search': fixture('orca-jira-search-children.json')
  })
  const epic = (await jiraEpic(cli, 'SHOP-40'))!
  assert.deepEqual(epic.tickets.map((t) => t.subtasks?.map((s) => [s.id, s.open, s.doing, s.status])), [[['SHOP-51', false, false, 'Done'], ['SHOP-52', true, true, 'In Progress']], [['SHOP-53', true, false, 'To Do']], []])
})

test('a failed subtask read keeps the epic and the subtasks of the read before it', async () => {
  const answers = { 'orca jira issue': fixture('orca-jira-issue-epic.json'), 'orca jira search': fixture('orca-jira-search-children.json') }
  const before = (await jiraEpic(fakeCli({ 'orca jira search parent in': { ok: true, result: [jiraSub(51, 'SHOP-41', 'Done', 'done')] }, ...answers }), 'SHOP-40'))!
  const read = (await jiraEpic(fakeCli({ 'orca jira search parent in': () => { throw new Error('boom') }, ...answers }), 'SHOP-40'))!
  assert.equal(read.tickets.length, 3)
  assert.deepEqual(keepSubtasks(read, before).tickets[0].subtasks?.map((s) => s.id), ['SHOP-51'])
})

test("a linked story with subtasks shows as an epic does, and its subtasks are not asked for children", async () => {
  const story = { ok: true, result: { key: 'SHOP-41', title: 'Coupon field', url: 'https://example.atlassian.net/browse/SHOP-41', issueType: { name: 'Story' } } }
  const cli = fakeCli({ 'orca jira issue': story, 'orca jira search': { ok: true, result: [jiraSub(51, 'SHOP-41', 'To Do', 'new')] } })
  assert.deepEqual((await jiraEpic(cli, 'SHOP-41'))?.tickets.map((t) => t.id), ['SHOP-51'])
  assert.equal(cli.calls.length, 2)
})
