import { assert, test } from 'orca/testing'
import { rows, epicWith } from '../../scenarios/ticket-row'
import { detailItems, foldedLine, hiddenWhenOpen, issueUrl, prSegments } from './derive'

const now = Date.now()
const epic = epicWith(Object.values(rows))
const fold = (name: string) => foldedLine(rows[name], now)
const detail = (name: string) => detailItems(rows[name], epic, now).map((i) => `${i.label}: ${i.value}`)

test('folded line per state, in the ticket table words', () => {
  assert.equal(fold('queued'), 'starts when a lane is free')
  assert.equal(fold('blocked'), 'Blocked by #1105, #1106')
  assert.equal(fold('running'), 'last activity 1 min ago')
  assert.equal(fold('retry-running'), 'Retry 1 of 1 · started just now')
  assert.equal(fold('needs-you'), 'asked 6 min ago · keeps its lane while it waits')
  assert.equal(fold('pr-open'), 'Checks running · review starts after checks')
  assert.equal(fold('in-review-two-prs'), 'Reviewer: Changes requested (2)')
  assert.equal(fold('checks-failing'), 'Checks 9/12 · 1 failing')
  assert.equal(fold('review-required'), 'Reviewer: reviewing · Review required')
  assert.equal(fold('merge-ready'), 'Reviewer: Approved · ready to merge')
  assert.equal(fold('merged'), 'merged 41 min ago')
  assert.equal(fold('failed'), 'Retry 1 of 1 · 2 checks failing')
  assert.equal(fold('stuck'), 'No activity for 34 min')
})

test('folded line falls back to nothing when the model has no data for it', () => {
  const bare = { ...rows.running, lastActivityAt: null, prs: [], retry: { count: 0, max: 1, firstProfile: null, firstError: null } }
  assert.equal(foldedLine(bare, now), null)
  assert.equal(foldedLine({ ...bare, state: 'PR open' }, now), null)
  assert.equal(foldedLine({ ...bare, state: 'Merged' }, now), null)
  assert.equal(foldedLine({ ...bare, state: 'Stuck' }, now), null)
  assert.equal(foldedLine({ ...rows.merged, state: 'Canceled' }, now), null, 'a canceled row shows no state line')
  assert.equal(foldedLine({ ...rows.merged, state: 'Canceled', status: 'Closed - Canceled' }, now), 'Closed - Canceled')
  assert.equal(foldedLine({ ...bare, state: 'Failed' }, now), null)
  assert.equal(foldedLine({ ...bare, state: 'Running', startedAt: null, retry: { ...bare.retry, count: 1 } }, now), 'Retry 1 of 1 · started just now')
  assert.equal(foldedLine({ ...rows['pr-open'], prs: [{ ...rows['pr-open'].prs[0], checks: { done: 8, total: 8, failing: 0, running: false } }] }, now), 'Checks 8/8')
  assert.equal(foldedLine({ ...rows['review-required'], prs: [] }, now), 'the lane finished · check its work')
  assert.equal(foldedLine({ ...rows['needs-you'], question: null }, now), 'keeps its lane while it waits')
})

test('PR segments word the state, checks and review, failing checks apart in danger', () => {
  const words = (p: Parameters<typeof prSegments>[0]) => prSegments(p).map((x) => (x.tone ? `${x.text} [${x.tone}]` : x.text))
  assert.deepEqual(words(rows['in-review-two-prs'].prs[1]), ['Open', 'Checks 12/12', 'Changes requested'])
  assert.deepEqual(words(rows['in-review-two-prs'].prs[0]), ['Merged', 'Checks 6/6', 'Approved'])
  assert.deepEqual(words(rows.failed.prs[0]), ['Draft', 'Checks 3/5', '2 checks failing [danger]'])
  assert.deepEqual(words(rows['checks-failing'].prs[0]), ['Open', 'Checks 9/12', '1 check failing [danger]'])
  assert.deepEqual(words(rows['pr-open'].prs[0]), ['Open', 'Checks running'])
  assert.deepEqual(words({ ...rows['pr-open'].prs[0], checks: { done: 0, total: 0, failing: 0, running: false } }), ['Open'], 'a PR with no checks names none')
  assert.equal(foldedLine({ ...rows['pr-open'], prs: [{ ...rows['pr-open'].prs[0], checks: { done: 0, total: 0, failing: 0, running: false } }] }, now), null)
})

test('an open row hides line 2 only where the links row repeats it', () => {
  const hidden = Object.keys(rows).filter((n) => hiddenWhenOpen(rows[n], fold(n)))
  assert.deepEqual(hidden, [], '"review starts after checks", "Reviewer: reviewing" and the retry are not links-row facts')
  const done = { ...rows['pr-open'], prs: [{ ...rows['pr-open'].prs[0], checks: { done: 8, total: 8, failing: 0, running: false } }] }
  assert.equal(fold('pr-open'), 'Checks running · review starts after checks')
  assert.equal(hiddenWhenOpen(done, foldedLine(done, now)), true, '"Checks 8/8" is exactly on the links row')
  assert.equal(hiddenWhenOpen(rows.merged, fold('merged')), false, '"merged 41 min ago" is not the PR state word')
  assert.equal(hiddenWhenOpen({ ...rows['in-review-two-prs'], prs: [] }, fold('in-review-two-prs')), false, 'no PR on the links row')
  assert.equal(hiddenWhenOpen(rows.running, null), false)
})

test('open detail keeps the board order and values', () => {
  assert.deepEqual(detail('queued'), ['Lane profile: Claude Code · Haiku 5.5 · low (planned)', 'Starts: when a lane is free (cap 3)'])
  assert.deepEqual(detail('blocked'), [])
  assert.deepEqual(detail('running'), ['Lane profile: Claude Code · Opus 5.5 · high', 'Lane: Running', 'Started: 18 min ago', 'Last activity: 1 min ago', 'Branch: wedgey/1106-order-totals'])
  assert.deepEqual(detail('retry-running'), ['Lane profile: Claude Code · Opus 5.5 · high', 'Lane: Running', 'Retry: Retry 1 of 1', 'First try: Claude Code · Sonnet 5.5 · medium', 'Branch: wedgey/1112-seed-data'])
  assert.deepEqual(detail('needs-you'), ['Lane profile: Claude Code · Sonnet 5.5 · medium', 'Lane: Needs you · keeps its lane while it waits'])
  assert.deepEqual(detail('pr-open'), ['Lane profile: Claude Code · Haiku 5.5 · low', 'Reviewer: starts after checks', 'Lane: Running'])
  assert.deepEqual(detail('in-review-two-prs'), ['Lane profile: Claude Code · Sonnet 5.5 · medium', 'Lane: Running · fixing 2 review comments', 'Reviewer: Changes requested (2)', 'Branch: wedgey/1105-order-detail'])
  assert.deepEqual(detail('checks-failing'), ['Lane profile: Claude Code · Sonnet 5.5 · medium', 'Lane: Running', 'Reviewer: starts after checks', 'Branch: wedgey/1105-order-detail'])
  assert.deepEqual(detail('review-required'), ['Lane profile: Claude Code · Haiku 5.5 · low', 'Reviewer: reviewing', 'Lane: Waiting for the reviewer'])
  assert.deepEqual(detail('merge-ready'), ['Lane profile: Claude Code · Haiku 5.5 · low', 'Reviewer: Approved', 'Lane: Ready to merge'])
  assert.deepEqual(detail('merged'), ['Lane profile: Claude Code · Sonnet 5.5 · medium', 'Merged: 41 min ago'])
  assert.deepEqual(detail('failed'), ['Lane profile: Claude Code · Opus 5.5 · high', 'Retry: Retry 1 of 1', 'First try: Claude Code · Sonnet 5.5 · medium', 'Branch: wedgey/1112-seed-data'])
  assert.deepEqual(detail('stuck'), ['Lane profile: Claude Code · Opus 5.5 · high', 'Lane: Keeps its lane while it waits', 'Started: 52 min ago', 'Last activity: 34 min ago', 'Branch: wedgey/1106-order-totals'])
})

test('one review comment is singular; no findings reads as waiting', () => {
  const one = { ...rows['in-review-two-prs'], verdict: { state: 'changes requested' as const, findings: 1 } }
  assert.match(detailItems(one, epic, now)[1].value as string, /fixing 1 review comment$/)
  const none = { ...one, verdict: { state: 'changes requested' as const, findings: null } }
  assert.equal(detailItems(none, epic, now)[1].value, 'Waiting for the reviewer')
  assert.equal(foldedLine(none, now), 'Reviewer: Changes requested')
})

test('a blocker links to the epic ticket, or to its issue when the epic does not list it', () => {
  assert.equal(issueUrl('wedgey/orca-plugins#1105', epic), rows['in-review-two-prs'].url)
  assert.equal(issueUrl('acme/shop#7', epic), 'https://github.com/acme/shop/issues/7')
})

test('a missing verdict reads the open PR review; Blocked draws no detail', () => {
  const cr = { ...rows['in-review-two-prs'], verdict: null }
  assert.equal(foldedLine(cr, now), 'Reviewer: Changes requested')
  assert.deepEqual(detailItems(cr, epic, now).map((i) => i.value).slice(1, 3), ['Waiting for the reviewer', 'Changes requested'])
  const closed = { ...cr, prs: [{ ...cr.prs[1], number: 1120, state: 'Closed' as const, review: 'Approved' as const }, ...cr.prs] }
  assert.equal(foldedLine(closed, now), 'Reviewer: Changes requested')
  const waiting = { ...rows['review-required'], verdict: null }
  assert.equal(detailItems(waiting, epic, now)[1].value, 'reviewing')
  const early = { ...rows['pr-open'], prs: [{ ...rows['pr-open'].prs[0], review: 'Changes requested' as const }] }
  assert.equal(detailItems(early, epic, now)[1].value, 'starts after checks')
  const ready = { ...rows['merge-ready'], verdict: null, prs: [{ ...rows['merge-ready'].prs[0], review: 'Approved' as const }] }
  assert.equal(detailItems(ready, epic, now)[1].value, 'Approved')
  assert.deepEqual(detailItems({ ...rows.blocked, profile: rows['needs-you'].profile, planned: true }, epic, now), [])
  const one = { ...rows.failed, prs: [{ ...rows.failed.prs[0], checks: { done: 4, total: 5, failing: 1, running: false } }] }
  assert.equal(foldedLine(one, now), 'Retry 1 of 1 · 1 check failing')
})

test('a Failed ticket whose only PR is Closed shows no checks failing', () => {
  const closed = { ...rows.failed.prs[0], state: 'Closed' as const }
  assert.equal(foldedLine({ ...rows.failed, prs: [closed] }, now), 'Retry 1 of 1')
})

test('a Jira ticket leads its folded line with its Jira status, and keeps it when open', () => {
  const t = { ...rows.queued, id: 'SHOP-42', status: 'To Do' }
  assert.equal(foldedLine(t, now), 'To Do · starts when a lane is free')
  assert.equal(foldedLine({ ...rows.running, status: 'In Progress', lastActivityAt: null }, now), 'In Progress')
  assert.equal(hiddenWhenOpen(t, foldedLine(t, now)), false)
})
