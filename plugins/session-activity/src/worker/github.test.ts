import { assert, test } from 'orca/testing'
import { fakeCli, fixture, issueAnswer } from './fixtures'
import { EPIC_QUERY, gitHub, ISSUE_QUERY, parseEpic, parseGitHubIssue, parseIssue, verdictOf } from './github'

test('parses an issue URL and an owner/repo#n id to the same epic', () => {
  const want = { owner: 'wedgey', repo: 'orca-plugins', n: 11, id: 'wedgey/orca-plugins#11', url: 'https://github.com/wedgey/orca-plugins/issues/11' }
  assert.deepEqual(parseGitHubIssue('https://github.com/wedgey/orca-plugins/issues/11'), want)
  assert.deepEqual(parseGitHubIssue('wedgey/orca-plugins#11'), want)
  assert.equal(parseGitHubIssue('#11'), null)
  assert.equal(parseGitHubIssue('https://gitlab.com/a/b/-/issues/1'), null)
})

test('recorded: epic #11 reads its sub-issues, closed blockers dropped and closed tickets not open', async () => {
  const cli = fakeCli({ 'gh api graphql': fixture('gh-epic-11.json') })
  const epic = await gitHub(cli).epic('https://github.com/wedgey/orca-plugins/issues/11')
  assert.deepEqual(cli.calls[0].slice(0, 5), ['gh', 'api', 'graphql', '-f', `query=${EPIC_QUERY}`])
  assert.deepEqual(cli.calls[0].slice(5), ['-f', 'owner=wedgey', '-f', 'repo=orca-plugins', '-F', 'n=11'])
  assert.equal(epic.id, 'wedgey/orca-plugins#11')
  assert.equal(epic.kind, 'github')
  assert.deepEqual(epic.tickets.map((t) => t.number), [12, 13, 14, 15, 16, 17, 18, 19, 20])
  const t12 = epic.tickets[0]
  assert.equal(t12.id, 'wedgey/orca-plugins#12')
  assert.deepEqual(t12.blockers, ['wedgey/orca-plugins#20'], 'the closed #19 is dropped')
  assert.deepEqual(epic.tickets.find((t) => t.number === 20)!.blockers, [])
  assert.equal(epic.tickets.find((t) => t.number === 18)!.open, false)
  assert.deepEqual(epic.tickets.find((t) => t.number === 18)!.prs.map((p) => p.state), ['Merged'])
})

test('hand-written: PR state, checks, review decision and the Reviewer line', () => {
  const epic = parseEpic(fixture('gh-epic-handwritten.json'))
  const [t1, t2, t3, t4] = epic.tickets
  assert.deepEqual(t1.prs[0], {
    number: 10, url: 'https://github.com/acme/app/pull/10', state: 'Open',
    checks: { done: 2, total: 2, failing: 0, running: false }, review: null,
    createdAt: '2026-12-01T10:00:00Z', branch: 'feat/1-a', verdict: { state: 'approved', findings: null }
  })
  assert.deepEqual(t2.prs[0].checks, { done: 1, total: 3, failing: 1, running: true })
  assert.equal(t2.prs[0].review, 'Changes requested')
  assert.deepEqual(t2.prs[0].verdict, { state: 'changes requested', findings: 3 })
  assert.deepEqual(t3.prs.map((p) => [p.number, p.state]), [[13, 'Draft'], [12, 'Closed']], 'newest first')
  assert.deepEqual(t3.prs[0].checks, { done: 0, total: 0, failing: 0, running: false })
  assert.equal(t3.prs[1].review, 'Review required')
  assert.deepEqual(t4.blockers, ['acme/app#1'])
})

test('a pending review with no submittedAt is skipped, not sorted', () => {
  const pr = {
    reviews: { nodes: [{ body: 'Reviewer: approved', submittedAt: null }, { body: 'Reviewer: changes requested · 2 findings', submittedAt: '2026-12-01T10:00:00Z' }] },
    comments: { nodes: [{ body: 'Reviewer: reviewing', createdAt: '2026-12-01T09:00:00Z' }] }
  }
  assert.deepEqual(verdictOf(pr), { state: 'changes requested', findings: 2 })
})

test('a GraphQL error or a missing issue throws', () => {
  assert.throws(() => parseEpic({ errors: [{ message: 'Could not resolve to an Issue' }] } as any), /Could not resolve/)
  assert.throws(() => parseEpic({ data: { repository: { issue: null } } } as any), /not found/)
})

test('openEpics lists only issues with sub-issues, in the workspace repo', async () => {
  const cli = fakeCli({
    'gh repo view': { nameWithOwner: 'wedgey/orca-plugins' },
    'gh api graphql': { data: { repository: { issues: { nodes: [
      { number: 11, title: 'Epic', url: 'https://github.com/wedgey/orca-plugins/issues/11', subIssuesSummary: { total: 9 } },
      { number: 30, title: 'Plain', url: 'https://github.com/wedgey/orca-plugins/issues/30', subIssuesSummary: { total: 0 } }
    ] } } } }
  })
  assert.deepEqual(await gitHub(cli).openEpics('wedgey/orca-plugins'), [{ id: 'wedgey/orca-plugins#11', title: 'Epic', ticketCount: 9 }])
  assert.deepEqual(cli.calls.at(-1)!.slice(-4), ['-f', 'owner=wedgey', '-f', 'repo=orca-plugins'], 'a numeric-looking name stays a string')
  assert.ok(!cli.calls.some((c) => c[1] === 'repo'), 'the repo comes from the caller')
  assert.equal(await gitHub(cli).repoOf('/repo'), 'wedgey/orca-plugins')
})

test('repoOfProject reads owner/repo from an Orca github.com project id only', () => {
  const tm = gitHub(fakeCli({}))
  assert.equal(tm.repoOfProject('github:wedgey/contexory'), 'wedgey/contexory')
  for (const id of ['github:ghe.example.com/acme/app', 'git:example.com/acme/app', 'repo:abc', '']) assert.equal(tm.repoOfProject(id), null, id)
})

test('an issue started on its own reads its open state and its PRs, newest first, with the epic read\'s PR shape', async () => {
  const cli = fakeCli({ 'gh api graphql': issueAnswer(3) })
  const issue = await gitHub(cli).issue('acme/app#3')
  assert.deepEqual(cli.calls[0].slice(4), [`query=${ISSUE_QUERY}`, '-f', 'owner=acme', '-f', 'repo=app', '-F', 'n=3'])
  assert.equal(issue.id, 'acme/app#3')
  assert.equal(issue.open, true)
  assert.deepEqual(issue.prs.map((p) => p.state), parseEpic(fixture('gh-epic-handwritten.json')).tickets[2].prs.map((p) => p.state))
  assert.equal(parseIssue(issueAnswer(1, { state: 'CLOSED' }) as any).open, false)
  assert.equal(parseIssue(issueAnswer(1, { subIssuesSummary: { total: 3 } }) as any).epic, true)
  assert.equal(parseIssue(issueAnswer(1) as any).epic, false)
  assert.throws(() => parseIssue({ errors: [{ message: 'Could not resolve' }] }), /Could not resolve/)
  assert.throws(() => parseIssue({ data: { repository: { issue: null } } }), /not found/)
  await assert.rejects(gitHub(cli).issue('#3'), /Not a GitHub issue/)
})

test('openIssues lists only issues without sub-issues; an error answer throws', async () => {
  const nodes = [
    { number: 11, title: 'Epic', url: 'https://github.com/Wedgey/orca-plugins/issues/11', subIssuesSummary: { total: 9 } },
    { number: 30, title: 'Plain', url: 'https://github.com/Wedgey/orca-plugins/issues/30', subIssuesSummary: { total: 0 } }
  ]
  const tm = gitHub(fakeCli({ 'gh api graphql': { data: { repository: { issues: { nodes } } } } }))
  assert.deepEqual(await tm.openIssues('Wedgey/orca-plugins'), [{ id: 'wedgey/orca-plugins#30', title: 'Plain' }])
  await assert.rejects(gitHub(fakeCli({ 'gh api graphql': { errors: [{ message: 'boom' }] } })).openIssues('a/b'), /boom/)
})

test('an issue closed as not planned or duplicate is canceled; completed or no reason is not', () => {
  const epic = parseEpic(fixture('gh-epic-handwritten.json'))
  const sub = epic.tickets[0]
  assert.equal(sub.canceled, false, 'a fixture without stateReason reads as before')
  const answer = fixture('gh-epic-handwritten.json')
  const nodes = answer.data.repository.issue.subIssues.nodes
  const reasons = ['NOT_PLANNED', 'DUPLICATE', 'COMPLETED', null]
  nodes.slice(0, 4).forEach((n: Record<string, unknown>, i: number) => Object.assign(n, { state: 'CLOSED', stateReason: reasons[i] }))
  assert.deepEqual(parseEpic(answer).tickets.slice(0, 4).map((t) => [t.open, t.canceled]), [[false, true], [false, true], [false, false], [false, false]])
  assert.match(EPIC_QUERY, /number title url state stateReason\n/)
  assert.match(ISSUE_QUERY, /stateReason/)
  const n = nodes[0].number
  assert.equal(parseIssue(issueAnswer(n, { state: 'CLOSED', stateReason: 'NOT_PLANNED' }) as any).canceled, true)
  assert.equal(parseIssue(issueAnswer(n, { state: 'CLOSED', stateReason: 'COMPLETED' }) as any).canceled, false)
})

test("a ticket's own sub-issues are its subtasks; a ticket without any has none", () => {
  const answer = fixture('gh-epic-handwritten.json')
  const [first] = answer.data.repository.issue.subIssues.nodes
  const sub = (number: number, state: string, stateReason: string | null = null) => ({ number, title: `Part ${number}`, url: `https://github.com/acme/app/issues/${number}`, state, stateReason })
  first.subIssues = { nodes: [sub(21, 'CLOSED', 'COMPLETED'), sub(22, 'OPEN'), sub(23, 'CLOSED', 'NOT_PLANNED')] }
  const [ticket, next] = parseEpic(answer).tickets
  assert.deepEqual(ticket.subtasks?.map((s) => [s.id, s.open, s.canceled]), [['acme/app#21', false, false], ['acme/app#22', true, false], ['acme/app#23', false, true]])
  assert.equal(next.subtasks, undefined)
})
