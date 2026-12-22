import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { epicA, loadingEpic, oneEpic, twoEpics } from './scenarios/shell-fixtures'

/** The Start form's own tabs; the panel's tabs are Tickets, Lanes and Activity. */
const START_FORM = { type: 'Tab', text: 'Task' }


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
  assert.ok(view.find({ type: 'Link', text: 'See why' }))
  assert.ok(view.find({ type: 'Button', text: 'Reply' }))
  const groups = view.findAll({ type: 'Collapsible', text: /lanes active/ })
  assert.equal(groups.length, 2)
  assert.match(groups[0].text ?? '', /#1103/)
  assert.match(groups[1].text ?? '', /#1140/)
  assert.ok(view.find({ type: 'Button', text: 'Start' }))
  await view.unmount()
})

test('one epic: its own heading, a one-line callout with a Reply link, and no group', async () => {
  const view = await mount(panel, { host: served(oneEpic()) })
  assert.ok(view.find({ type: 'Callout', text: /#1107 needs you/ }))
  assert.equal(view.find({ type: 'Text', text: /asked \d+ min ago/ }), null)
  assert.ok(view.find({ type: 'Heading', text: /#1103 Order history/ }))
  assert.equal(view.findAll({ type: 'Collapsible', text: /lanes active/ }).length, 0)
  assert.ok(view.find({ type: 'Link', text: 'Reply' }))
  assert.ok(view.find({ type: 'Link', text: 'See why' }))
  assert.equal(view.find({ type: 'Link', text: /on GitHub/ })?.text, '#1103 on GitHub', 'the epic head keeps its link')
  assert.ok(view.find({ type: 'Progress', text: /1 of 5 merged/ }) ?? view.find({ type: 'Progress' }))
  await view.unmount()
})

test('a badge is hidden at zero', async () => {
  const quiet = twoEpics()
  quiet.epics = [{ ...epicA(), tickets: epicA().tickets.filter((t) => t.state === 'Merged'), counts: { ...epicA().counts, needsYou: 0, failed: 0 } }]
  const view = await mount(panel, { host: served(quiet) })
  assert.equal(view.find({ type: 'Badge', text: /needs you|failed/ }), null)
  await view.unmount()
})

test('Reply opens the epic group and the ticket row', async () => {
  const view = await mount(panel, { host: served(twoEpics()), persisted: { plugin: { 'open-epics': { 'wedgey/orca-plugins#1103': false } } } })
  await view.press({ type: 'Button', text: 'Reply' })
  assert.equal((view.persisted.plugin['open-tickets'] as Record<string, boolean>)['wedgey/orca-plugins#1107'], true)
  assert.equal((view.persisted.plugin['open-epics'] as Record<string, boolean>)['wedgey/orca-plugins#1103'], true)
  await view.unmount()
})

test('the header Start opens the form and hides while it is open; Cancel closes it', async () => {
  const view = await mount(panel, { host: served(twoEpics()) })
  assert.equal(view.find(START_FORM), null)
  await view.press({ type: 'Button', text: 'Start' })
  assert.ok(view.find(START_FORM))
  assert.equal(view.find({ type: 'Card' }), null, 'the form sits in a bordered Box, so the panel inset is not doubled')
  assert.equal(view.findAll({ type: 'Button', text: 'Start' }).length, 0, 'the header Start hides, and the form draws its own once the list loads')
  await view.press({ type: 'Button', text: 'Cancel' })
  assert.equal(view.find(START_FORM), null)
  await view.unmount()
})

test('a first load shows the heading, the GitHub link and a spinner, no tabs', async () => {
  const view = await mount(panel, { host: served({ epics: [loadingEpic()], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }) })
  assert.ok(view.find({ type: 'Heading', text: '#1103' }))
  assert.ok(view.find({ type: 'Spinner' }))
  assert.equal(view.find({ type: 'Tabs' }), null)
  assert.equal(view.find({ type: 'Button', text: 'Start' }), null)
  await view.unmount()
})

test('with nothing running the panel is the empty Activity view; the Start form hides the empty line', async () => {
  const view = await mount(panel, { host: served({ epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }) })
  assert.ok(view.find({ type: 'Heading', text: 'Activity' }))
  assert.ok(view.find({ type: 'Text', text: 'No activity yet. Press Start to run an epic, an issue or a task.' }))
  assert.equal(view.find({ type: 'Tabs' }), null)
  assert.equal(view.find(START_FORM), null)
  await view.press({ type: 'Button', text: 'Start' })
  assert.ok(view.find(START_FORM))
  assert.equal(view.find({ type: 'Text', text: /No activity yet/ }), null)
  assert.equal(view.findAll({ type: 'Button', text: 'Start' }).length, 0, 'the toggle hides while the card is open')
  await view.press({ type: 'Button', text: 'Cancel' })
  assert.equal(view.find(START_FORM), null)
  assert.ok(view.find({ type: 'Button', text: 'Start' }))
  await view.unmount()
})

test('the header chip shows while the row that needs you is folded', async () => {
  let view = await mount(panel, { host: served(oneEpic()) })
  assert.ok(view.find({ type: 'Badge', text: '1 needs you' }))
  await view.press({ type: 'Link', text: 'Reply' })
  assert.equal(view.find({ type: 'Badge', text: '1 needs you' }), null)
  assert.ok(view.find({ type: 'Badge', text: '1 failed' }))
  await view.unmount()
  view = await mount(panel, { host: served(twoEpics()), persisted: { plugin: { 'open-tickets': { 'wedgey/orca-plugins#1107': true } } } })
  assert.equal(view.find({ type: 'Badge', text: '1 needs you' }), null, '#1103 is the first group, open by default')
  await view.unmount()
})

test('the Lanes tab: the shared cap, a line per epic, lanes as rows, queued as a line', async () => {
  const calls: unknown[] = []
  const host = served(twoEpics(), { 'session.open': (input: unknown) => (calls.push(input), { opened: true }) })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'lanes' } } })
  assert.deepEqual(view.errors, [])
  assert.equal(view.find(START_FORM), null)
  assert.ok(view.find({ type: 'Text', text: '3 of 3 lanes in use' }))
  assert.ok(view.find({ type: 'Text', text: '#1103 · 1 of 5 merged' }))
  assert.ok(view.find({ type: 'Text', text: '#1140 · 0 of 3 merged' }))
  assert.ok(view.find({ type: 'Collapsible', text: /#1105 Order details/ }))
  assert.ok(view.find({ type: 'Badge', text: 'In review' }))
  assert.ok(view.find({ type: 'Link', text: 'PR #31' }))
  assert.ok(view.find({ type: 'Text', text: 'Checks 3/3' }))
  assert.ok(view.find({ type: 'Text', text: 'keeps its lane while it waits' }))
  assert.ok(view.find({ type: 'Text', text: /#1109.*starts when a lane is free/ }))
  assert.equal(view.find({ type: 'Link', text: 'Open lane session' }), null, 'a folded row hides its session link')
  await view.toggle({ type: 'Collapsible', text: /#1105 Order details/ })
  assert.equal((view.persisted.plugin['open-lanes'] as Record<string, boolean>)['wedgey/orca-plugins#1105'], true)
  assert.ok(view.find({ type: 'KeyValue', text: /Claude Code · Sonnet · medium/ }))
  await view.press({ type: 'Link', text: 'Open lane session' })
  assert.deepEqual(calls[0], { kind: 'lane', ticketId: 'wedgey/orca-plugins#1105' })
  await view.unmount()
})

test('a lane quiet for 30 min turns its line warning; one epic still draws its group line', async () => {
  const quiet = oneEpic()
  quiet.epics[0].tickets = quiet.epics[0].tickets.map((t) => (t.number === 1105 ? { ...t, lastActivityAt: new Date(Date.now() - 34 * 60_000).toISOString() } : t))
  const view = await mount(panel, { host: served(quiet), persisted: { plugin: { tab: 'lanes' } } })
  assert.equal(view.find({ type: 'Text', text: 'last activity 34 min ago' })?.props.tone, 'warning')
  assert.ok(view.find({ type: 'Text', text: '#1103 · 1 of 5 merged' }))
  await view.unmount()
})

test('the Activity tab: no icons, no caption, words then time and epic, a badge only on an unresolved ask', async () => {
  const view = await mount(panel, { host: served(twoEpics()), persisted: { plugin: { tab: 'activity' } } })
  const items = view.findAll({ type: 'ListItem' })
  assert.equal(items.length, 7)
  assert.ok(items.every((i) => i.props.icon === undefined))
  assert.equal(view.find({ type: 'List' })?.props.label, undefined)
  assert.deepEqual(items.map((i) => i.props.title), ['#1107 needs you', '#1105 Reviewer: Changes requested (2)', 'PR #31 opened for #1105', '#1104 Merged (PR #30)', '#1112 Failed after Retry 1 of 1', '#1105 Lane started', 'Epic #1103 started'])
  assert.ok(view.find({ type: 'Link', text: '#1103' }))
  assert.equal(view.findAll({ type: 'Badge', text: 'Needs you' }).length, 1)
  await view.unmount()
})

test('the epics.changed push replaces the model', async () => {
  const view = await mount(panel, { host: served(oneEpic()) })
  await view.post('epics.changed', twoEpics())
  assert.ok(view.find({ type: 'Heading', text: '2 epics' }))
  await view.unmount()
})
