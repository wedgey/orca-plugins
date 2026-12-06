import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { epicWith } from '../scenarios/status-bar'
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
  return { w, store, notify: (e: Parameters<typeof notify>[0]) => notify(e) }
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
