import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { epicA, oneEpic, twoEpics } from './scenarios/shell-fixtures'


const served = (model: unknown, requests: Record<string, unknown> = {}) => mockHost({ requests: { 'epics.get': model, ...requests } as never })

test('several epics: a count heading, badges that sum, and the first group open', async () => {
  const view = await mount(panel, { host: served(twoEpics()) })
  assert.deepEqual(view.errors, [])
  assert.ok(view.find({ type: 'Heading', text: '2 epics' }))
  assert.ok(view.find({ type: 'Badge', text: '2 needs you' }))
  assert.ok(view.find({ type: 'Badge', text: '1 failed' }))
  assert.ok(view.find({ type: 'Callout', text: /#1107/ }))
  assert.equal(view.findAll({ type: 'Collapsible' }).length, 2)
  await view.unmount()
})

test('one epic: its own heading, a Go to link, and no group', async () => {
  const view = await mount(panel, { host: served(oneEpic()) })
  assert.ok(view.find({ type: 'Heading', text: /#1103 Order history/ }))
  assert.equal(view.findAll({ type: 'Collapsible' }).length, 0)
  assert.ok(view.find({ type: 'Link', text: 'Go to #1107' }))
  await view.unmount()
})

test('a badge is hidden at zero', async () => {
  const quiet = twoEpics()
  quiet.epics = [{ ...epicA(), tickets: epicA().tickets.filter((t) => t.state === 'Merged'), counts: { ...epicA().counts, needsYou: 0, failed: 0 } }]
  const view = await mount(panel, { host: served(quiet) })
  assert.equal(view.find({ type: 'Badge', text: /needs you|failed/ }), null)
  await view.unmount()
})

test('Go to opens the epic group, switches to Tickets and opens the ticket row', async () => {
  const view = await mount(panel, { host: served(twoEpics()), persisted: { plugin: { tab: 'lanes' } } })
  assert.ok(view.summary().some((l) => l.includes('"Lanes" selected')))
  await view.select({ type: 'Tabs' }, 'tickets')
  await view.press({ type: 'Button', text: 'Go to #1142' })
  assert.equal(view.persisted.plugin['tab'], 'tickets')
  assert.equal((view.persisted.plugin['open-tickets'] as Record<string, boolean>)['wedgey/orca-plugins#1142'], true)
  assert.equal((view.persisted.plugin['open-epics'] as Record<string, boolean>)['wedgey/orca-plugins#1140'], true)
  await view.unmount()
})

test('the Lanes tab shows holders as cards, queued tickets as a line, and opens a lane session', async () => {
  const calls: unknown[] = []
  const host = served(twoEpics(), { 'session.open': (input: unknown) => (calls.push(input), { opened: true }) })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'lanes' } } })
  assert.ok(view.find({ type: 'Card', text: /#1105 Order details/ }))
  assert.equal(view.find({ type: 'Card', text: /#1109/ }), null)
  assert.ok(view.find({ type: 'Text', text: 'starts when a lane is free' }))
  await view.press({ type: 'Link', text: 'Open lane session' })
  assert.deepEqual(calls[0], { kind: 'lane', ticketId: 'wedgey/orca-plugins#1105' })
  await view.unmount()
})

test('the Activity tab lists newest first and badges only an unresolved ask', async () => {
  const view = await mount(panel, { host: served(twoEpics()), persisted: { plugin: { tab: 'activity' } } })
  assert.ok(view.summary().some((l) => l.includes('7 item(s)')))
  assert.equal(view.findAll({ type: 'Badge', text: 'Needs you' }).length, 1)
  await view.unmount()
})

test('the epics.changed push replaces the model', async () => {
  const view = await mount(panel, { host: served(oneEpic()) })
  await view.post('epics.changed', twoEpics())
  assert.ok(view.find({ type: 'Heading', text: '2 epics' }))
  await view.unmount()
})
