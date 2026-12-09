import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { epicWith } from '../scenarios/status-bar'
import { runWith } from './fixtures'
import { noticesFor, notifier } from './notifications'

test('a needs-you lane, a failed lane and a done epic each make one notice, worded as the copy says', () => {
  assert.deepEqual(noticesFor([epicWith(1103, 9, 1, ['Needs you'])]).map(({ title, body }) => ({ title, body })), [{ title: '#1104 needs you · Epic #1103', body: 'Which way?' }])
  assert.deepEqual(noticesFor([epicWith(1103, 9, 1, ['Failed'])]).map(({ title, body }) => ({ title, body })), [{ title: '#1104 failed · Epic #1103', body: 'check failed twice' }])
  assert.deepEqual(noticesFor([epicWith(1103, 9, 9, [], { end: 'done' })]).map(({ title, body }) => ({ title, body })), [{ title: 'Epic #1103 is done', body: 'All 9 tickets are merged.' }])
})
test('a running epic makes no notice', () => assert.deepEqual(noticesFor([epicWith(1103, 9, 1, ['Running'])]), []))

async function mount(stored: string[] | null = null) {
  const store = new Map<string, unknown>(stored ? [['notified', stored]] : [])
  let notify!: ReturnType<typeof notifier>
  const w = await mountWorker(
    { default: (orca: any) => { notify = notifier({ ...orca, storage: { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: unknown) => void store.set(k, v) } }) } } as never,
    { host: mockHost({}) }
  )
  return { w, store, notify: (e: Parameters<typeof notify>[0], runs: Parameters<typeof notify>[1] = []) => notify(e, runs) }
}

test('each notice shows once, and not again on the next poll', async () => {
  const { w, notify } = await mount()
  const epics = [epicWith(1103, 9, 1, ['Needs you', 'Failed'])]
  await notify(epics)
  await notify(epics)
  assert.equal(w.host.callsOf('notifications.show').length, 2)
})
test('a lane that asks again, with a new question time, notifies again', async () => {
  const { w, notify } = await mount()
  const first = epicWith(1103, 9, 1, ['Needs you'])
  await notify([first])
  first.tickets[0].question!.askedAt = '2026-12-06T11:00:00Z'
  await notify([first])
  assert.equal(w.host.callsOf('notifications.show').length, 2)
})
test('a restart keeps the shown keys', async () => {
  const a = await mount()
  const epics = [epicWith(1103, 9, 9, [], { end: 'done' })]
  await a.notify(epics)
  const b = await mount([...(a.store.get('notified') as string[])])
  await b.notify(epics)
  assert.equal(b.w.host.callsOf('notifications.show').length, 0)
})
test('an unreadable epic keeps its keys and does not renotify when it reads again', async () => {
  const { w, notify } = await mount()
  const e = epicWith(1103, 9, 1, ['Failed'])
  await notify([e])
  await notify([{ ...e, readError: { source: 'github', message: 'rate limited' }, tickets: [] }])
  await notify([e])
  assert.equal(w.host.callsOf('notifications.show').length, 1)
})

test('a long question is cut to the host limit', async () => {
  const { w, notify } = await mount()
  const e = epicWith(1103, 9, 1, ['Needs you'])
  e.tickets[0].question!.text = 'x'.repeat(2000)
  await notify([e])
  assert.equal(((w.host.callsOf('notifications.show')[0] as any).body as string).length, 1000)
})

test('a notice the host did not deliver is tried again, then remembered once delivered', async () => {
  const host = mockHost({ results: { 'notifications.show': { delivered: false } } })
  const store = new Map<string, unknown>()
  let notify!: ReturnType<typeof notifier>
  const w = await mountWorker(
    { default: (orca: any) => { notify = notifier({ ...orca, storage: { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: unknown) => void store.set(k, v) } }) } } as never,
    { host }
  )
  const epics = [epicWith(1103, 9, 9, [], { end: 'done' })]
  await notify(epics)
  await notify(epics)
  assert.equal(w.host.callsOf('notifications.show').length, 2)
  assert.equal(store.has('notified'), false)
})
test('overlapping polls show a notice once', async () => {
  const { w, notify } = await mount()
  const epics = [epicWith(1103, 9, 9, [], { end: 'done' })]
  await Promise.all([notify(epics), notify(epics)])
  assert.equal(w.host.callsOf('notifications.show').length, 1)
})

test('runs: needs you, failed, stopped and done each make one notice, worded as the copy says', () => {
  const merged = { number: 1176, url: 'u', state: 'Merged', checks: { done: 1, total: 1, failing: 0, running: false }, review: null } as const
  const q = { text: 'Keep the 0.3.4 section, or replace it?', askedAt: '2026-12-07T01:58:00.000Z', replySupported: false }
  const notices = noticesFor([], [
    runWith('task', 'Needs you', ['Doing'], { question: q }),
    runWith('task', 'Failed', ['Done', 'Failed'], { error: 'Run the e2e spec failed: Spec times out after 120 s.' }),
    runWith('task', 'Stopped', ['Done', 'To do', 'To do']),
    runWith('task', 'Stopped', ['Done', 'To do']),
    runWith('task', 'Stopped', ['Done']),
    runWith('issue', 'Merged', ['Done'], { prs: [merged] }),
    runWith('task', 'Done', ['Done', 'Done', 'Done']),
    runWith('task', 'Done'),
    runWith('issue', 'Stuck'),
    runWith('issue', 'Running', ['Doing'])
  ])
  assert.deepEqual(notices.map(({ title, body }) => [title, body]), [
    ['README task needs you', 'Keep the 0.3.4 section, or replace it?'],
    ['README task failed', 'Run the e2e spec failed: Spec times out after 120 s.'],
    ['README task stopped', 'The session ended with 2 steps left.'],
    ['README task stopped', 'The session ended with 1 step left.'],
    ['README task stopped', 'The session ended.'],
    ['#1171 is done', 'PR #1176 is merged.'],
    ['README task is done', 'All 3 steps are done.'],
    ['README task is done', undefined],
    ['#1171 needs you', undefined]
  ])
  assert.equal(notices[0].key, 'task:run_readme|needs|2026-12-07T01:58:00.000Z')
  assert.equal(noticesFor([], [runWith('task', 'Failed')])[0].body, undefined)
})

test('a run that could not be read keeps its shown keys and shows nothing new', async () => {
  const { w, store, notify } = await mount(['wedgey/storefront#1171|failed'])
  await notify([], [runWith('issue', 'Stopped', [], { readError: { source: 'github', message: 'down' } })])
  assert.equal(w.host.callsOf('notifications.show').length, 0)
  assert.deepEqual(store.get('notified'), ['wedgey/storefront#1171|failed'])
  await notify([], [runWith('issue', 'Stopped')])
  assert.equal(w.host.callsOf('notifications.show').length, 1)
})

test('a Jira epic names its ticket and itself by key', () => {
  const e = epicWith(1103, 9, 1, ['Needs you'])
  const jira = { ...e, id: 'SHOP-40', tickets: e.tickets.map((t, i) => ({ ...t, id: `SHOP-${41 + i}` })) }
  assert.equal(noticesFor([jira])[0].title, 'SHOP-41 needs you · Epic SHOP-40')
})

test('a canceled ticket never notifies as merged; the epic is done when the rest merged', () => {
  assert.deepEqual(noticesFor([epicWith(1103, 3, 1, ['Canceled', 'Running'])]), [])
  assert.deepEqual(noticesFor([epicWith(1103, 4, 3, ['Canceled'], { end: 'done' })]).map(({ title, body }) => ({ title, body })), [{ title: 'Epic #1103 is done', body: 'All 3 tickets are merged.' }])
})

test('a canceled run makes no notice, never "is done"', () => {
  assert.deepEqual(noticesFor([], [runWith('issue', 'Canceled', ['Done'])]), [])
})
