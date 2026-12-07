import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { epicA, loadingEpic, oneEpic, twoEpics } from './scenarios/shell-fixtures'


const served = (model: unknown, requests: Record<string, unknown> = {}) => mockHost({ requests: { 'epics.get': model, ...requests } as never })

test('several epics: a count heading, badges that sum, and groups in start order with the oldest open', async () => {
  const view = await mount(panel, { host: served(twoEpics()) })
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  assert.ok(view.find({ type: 'Heading', text: '2 epics' }))
  assert.ok(view.find({ type: 'Badge', text: '1 needs you' }))
  assert.ok(view.find({ type: 'Badge', text: '1 failed' }))
  assert.ok(view.find({ type: 'Callout', text: /#1107 .* · in #1103/ }))
  assert.equal(view.find({ type: 'Callout', text: /#1107 .* · in #1103 Order/ }), null)
  assert.ok(view.find({ type: 'Link', text: 'Go to #1112' }))
  const groups = view.findAll({ type: 'Collapsible', text: /lanes active/ })
  assert.equal(groups.length, 2)
  assert.match(groups[0].text ?? '', /#1103/)
  assert.match(groups[1].text ?? '', /#1140/)
  assert.ok(view.find({ type: 'Button', text: 'Start epic' }))
  await view.unmount()
})

test('one epic: its own heading, a one-line callout with a Go to link, and no group', async () => {
  const view = await mount(panel, { host: served(oneEpic()) })
  assert.ok(view.find({ type: 'Callout', text: /#1107 needs you/ }))
  assert.equal(view.find({ type: 'Text', text: /asked \d+ min ago/ }), null)
  assert.ok(view.find({ type: 'Heading', text: /#1103 Order history/ }))
  assert.equal(view.findAll({ type: 'Collapsible', text: /lanes active/ }).length, 0)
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

test('Go to opens the epic group and the ticket row', async () => {
  const view = await mount(panel, { host: served(twoEpics()), persisted: { plugin: { 'open-epics': { 'wedgey/orca-plugins#1103': false } } } })
  await view.press({ type: 'Button', text: 'Go to #1107' })
  assert.equal((view.persisted.plugin['open-tickets'] as Record<string, boolean>)['wedgey/orca-plugins#1107'], true)
  assert.equal((view.persisted.plugin['open-epics'] as Record<string, boolean>)['wedgey/orca-plugins#1103'], true)
  await view.unmount()
})

test('the header button opens and closes the Start epic form above the tabs', async () => {
  const view = await mount(panel, { host: served(twoEpics()) })
  assert.equal(view.find({ type: 'Card', text: /Start epic/ }), null)
  await view.press({ type: 'Button', text: 'Start epic' })
  assert.ok(view.find({ type: 'Card', text: /Start epic/ }))
  await view.press({ type: 'Button', text: 'Start epic' })
  assert.equal(view.find({ type: 'Card', text: /Start epic/ }), null)
  await view.unmount()
})

test('a first load shows the heading, the GitHub link and a spinner, no tabs', async () => {
  const view = await mount(panel, { host: served({ epics: [loadingEpic()], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] }) })
  assert.ok(view.find({ type: 'Heading', text: '#1103' }))
  assert.ok(view.find({ type: 'Spinner' }))
  assert.equal(view.find({ type: 'Tabs' }), null)
  assert.equal(view.find({ type: 'Button', text: 'Start epic' }), null)
  await view.unmount()
})

test('with no epic the panel is the empty Activity view with a Start epic button that opens the form', async () => {
  const view = await mount(panel, { host: served({ epics: [], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] }) })
  assert.ok(view.find({ type: 'Heading', text: 'Activity' }))
  assert.ok(view.find({ type: 'Text', text: /No activity yet/ }))
  assert.equal(view.find({ type: 'Tabs' }), null)
  assert.equal(view.find({ type: 'Card', text: /Start epic/ }), null)
  await view.press({ type: 'Button', text: 'Start epic' })
  assert.ok(view.find({ type: 'Card', text: /Start epic/ }))
  assert.equal(view.find({ type: 'Button', text: 'Start epic' }), null, 'the toggle hides while the card is open')
  await view.press({ type: 'Button', text: 'Cancel' })
  assert.equal(view.find({ type: 'Card', text: /Start epic/ }), null)
  assert.ok(view.find({ type: 'Button', text: 'Start epic' }))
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
  assert.ok(view.find({ type: 'Link', text: 'PR #31' }))
  assert.ok(view.find({ type: 'ListItem', text: /Changes requested \(2\)/ }))
  assert.equal(view.findAll({ type: 'Badge', text: 'Needs you' }).length, 1)
  await view.unmount()
})

test('the epics.changed push replaces the model', async () => {
  const view = await mount(panel, { host: served(oneEpic()) })
  await view.post('epics.changed', twoEpics())
  assert.ok(view.find({ type: 'Heading', text: '2 epics' }))
  await view.unmount()
})
