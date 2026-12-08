import { assert, test } from 'orca/testing'
import { CliError } from './cli'
import { fakeCli, fixture } from './fixtures'
import { listPrs } from './github'
import { isJiraKey, jiraEpic, keyIn, numberIn, parseJiraUrl, withPrs } from './jira'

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
    ['orca', 'jira', 'search', 'parent = SHOP-40', '--limit', '100', '--json']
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

test('gh pr list: the PRs of a repo with state, checks, review and the Reviewer line', async () => {
  const cli = fakeCli({ 'gh pr list': fixture('gh-pr-list.json') })
  const prs = await listPrs(cli, 'acme/shop')
  assert.deepEqual(cli.calls[0], ['gh', 'pr', 'list', '--repo', 'acme/shop', '--state', 'all', '--limit', '30', '--json', 'number,url,title,state,isDraft,createdAt,headRefName,reviewDecision,statusCheckRollup,reviews,comments'])
  const [p71, p70, p69] = prs
  assert.deepEqual(
    { ...p71, title: undefined },
    { number: 71, url: 'https://github.com/acme/shop/pull/71', state: 'Open', checks: { done: 2, total: 3, failing: 0, running: true }, review: null, createdAt: '2026-12-08T10:00:00Z', branch: 'feat/shop-41-coupon-field', verdict: { state: 'changes requested', findings: 2 }, title: undefined }
  )
  assert.equal(p70.state, 'Merged')
  assert.equal(p70.review, 'Approved')
  assert.equal(p70.title, 'SHOP-41: coupon model')
  assert.equal(p69.state, 'Draft')
})

test('withPrs: a ticket gets the PRs naming its key in the branch or title, newest first; SHOP-410 is not SHOP-41', async () => {
  const cli = fakeCli({ 'orca jira issue': fixture('orca-jira-issue-epic.json'), 'orca jira search': fixture('orca-jira-search-children.json'), 'gh pr list': fixture('gh-pr-list.json') })
  const epic = withPrs((await jiraEpic(cli, 'SHOP-40'))!, [...(await listPrs(cli, 'acme/shop')).reverse()])
  assert.deepEqual(epic.tickets[0].prs.map((p) => p.number), [71, 70])
  assert.deepEqual(epic.tickets[0].prs[0].branch, 'feat/shop-41-coupon-field')
  assert.deepEqual(epic.tickets[1].prs, [])
  assert.equal('title' in epic.tickets[0].prs[0], false, 'the title is only for the match')
})

test('a bare ticket number matches a branch only as a whole token between / - _ or the ends', () => {
  assert.equal(numberIn('7363', 'feat/7363-seed-demo'), true)
  assert.equal(numberIn('7363', '7363'), true)
  assert.equal(numberIn('7363', 'fix_7363'), true)
  assert.equal(numberIn('7363', 'feat/17363-x'), false)
  assert.equal(numberIn('7363', 'fix/73630'), false)
  assert.equal(numberIn('7363', 'feat/OPS-7363-x'), false)
  assert.equal(numberIn('7363', 'fix-7363'), true)
})

test('withPrs: a branch with only the bare number matches its ticket; a title with only the bare number does not', async () => {
  const cli = fakeCli({ 'orca jira issue': fixture('orca-jira-issue-epic.json'), 'orca jira search': fixture('orca-jira-search-children.json') })
  const base = (await jiraEpic(cli, 'SHOP-40'))!
  const pr = (number: number, branch: string, title: string) => ({ number, url: `u${number}`, state: 'Open' as const, checks: { done: 0, total: 0, failing: 0, running: false }, review: null, createdAt: `2026-12-0${number}T00:00:00Z`, branch, verdict: null, title })
  const epic = withPrs(base, [pr(1, 'feat/42-tax-line', 'Tax line'), pr(2, 'feat/142-x', 'Fix 42'), pr(3, 'fix/420', 'x')])
  assert.deepEqual(epic.tickets[1].prs.map((p) => p.number), [1])
  assert.deepEqual(epic.tickets[0].prs, [])
})
