import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../panel'
import type { Model } from '../model/types'
import { agent, epicAtWork, todo, work, workModel } from '../scenarios/work'
import { ticket } from '../scenarios/shell-fixtures'
import { agentLine, cardsOf, closedLine, groupTickets, waitingLine, workBadge, workLine } from './work/derive'

const boot = (m: Model, calls: unknown[] = []) =>
  mount(panel, { host: mockHost({ requests: { 'epics.get': m, 'session.open': (i: unknown) => (calls.push(i), { opened: true }) } as never }) })
const text = (v: { tree(): unknown }) => JSON.stringify(v.tree())

test('work with no ticket draws a card: what it is, what the agent does now, where; Open session opens it', async () => {
  const calls: unknown[] = []
  const view = await boot(workModel([work()]), calls)
  assert.deepEqual(view.errors, [])
  assert.ok(view.find({ type: 'Text', text: 'Compare two checkout layouts' }))
  assert.ok(view.find({ type: 'Badge', text: 'Working' }))
  assert.ok(view.find({ type: 'Badge', text: '1 working' }))
  assert.ok(view.find({ type: 'Text', text: 'Working 4 min · Reading the cart tests' }))
  assert.ok(view.find({ type: 'Text', text: 'checkout-copy · wedgey/checkout-copy' }))
  assert.ok(!text(view).includes('No activity yet'))
  await view.press({ type: 'Link', text: 'Open session' })
  assert.deepEqual(calls, [{ kind: 'workspace', workspaceId: '|repo::/work/checkout-copy' }])
  await view.unmount()
})

test('a session that waits shows its words in a callout; an empty workspace keeps the empty view', async () => {
  const asks = await boot(workModel([work({ agent: agent('Needs you', { message: 'Keep the old layout?' }) })]))
  assert.ok(asks.find({ type: 'Callout', text: /Keep the old layout\?/ }))
  await asks.unmount()
  const none = await boot(workModel([]))
  assert.ok(text(none).includes('No activity yet'))
  await none.unmount()
})

test('an epic: active tickets on top with their agent, merged ones folded, and a child with no ticket as its own card', async () => {
  const view = await boot(epicAtWork())
  assert.deepEqual(view.errors, [])
  const titles = view.findAll({ type: 'Collapsible' }).map((c) => c.props.title)
  assert.deepEqual(titles, ['1 idle workspace', '#1105 Order details with every line item and its refunds', '#1106 Terms page', '#1107 Reorder button', '1 merged'])
  assert.equal(view.find({ type: 'Collapsible', text: /^1 merged/ })?.props.open, false)
  await view.toggle({ type: 'Collapsible', text: /^1 merged/ })
  assert.ok(view.find({ type: 'Collapsible', text: /#1104 Order list/ }))
  assert.equal(view.find({ type: 'Collapsible', text: /#1105/ })?.props.description, 'Working 4 min: PR #1176 review: 12 fixes · Checks 2/4 · 2 failing')
  assert.equal(view.find({ type: 'Collapsible', text: /#1106/ })?.props.description, 'the lane finished · check its work')
  assert.ok(view.find({ type: 'Text', text: 'Orchestrator: Idle 12 min' }))
  assert.ok(view.find({ type: 'Text', text: 'Fix the flaky cart test' }))
  assert.ok(view.find({ type: 'Badge', text: '2 working' }))
  await view.unmount()
})

test('lines and badges of a workspace', () => {
  const now = Date.now()
  assert.equal(agentLine(agent('Working', { title: 'A', since: null }), now), 'Working: A')
  assert.equal(agentLine(agent('Working', { title: 'A' }), now, 'A'), 'Working 4 min')
  assert.equal(agentLine(agent('Needs you'), now), 'Needs you for 4 min')
  assert.equal(workLine(work({ agents: 2 }), now), 'Working 4 min · Reading the cart tests · 2 sessions open')
  assert.equal(workBadge(work({ agent: null })), null)
  assert.deepEqual(cardsOf([work({ shownIn: 'x' })]), { focused: null, others: [], quiet: [] })
})

test('a ticket an agent works is active whatever its state; canceled ones count apart', () => {
  const g = groupTickets([ticket(1, 2, 'a', 'Queued', { agent: agent('Working') }), ticket(1, 3, 'b', 'Merged'), ticket(1, 4, 'c', 'Canceled'), ticket(1, 5, 'd', 'Needs you'), ticket(1, 6, 'e', 'Blocked')])
  assert.deepEqual([g.active, g.waiting, g.closed].map((l) => l.map((t) => t.number)), [[5, 2], [6], [3, 4]])
  assert.equal(closedLine(g.closed), '1 merged · 1 canceled')
})

test('an open row shows its key on top and the whole title once, below it', async () => {
  const view = await boot(epicAtWork())
  await view.toggle({ type: 'Collapsible', text: /#1105 / })
  assert.equal(view.find({ type: 'Collapsible', text: /^#1105/ })?.props.title, '#1105')
  assert.equal(view.findAll({ type: 'Text', text: 'Order details with every line item and its refunds' }).length, 1)
  await view.unmount()
})

test('tickets whose run was not read are not listed as to do', () => {
  const g = groupTickets([ticket(1, 2, 'a', 'Unknown')])
  assert.deepEqual([g.active.length, waitingLine(g.waiting)], [0, 'Not read · 1'])
  assert.equal(waitingLine([ticket(1, 2, 'a', 'Queued')]), 'To do · 1')
})

test('a failed open shows its reason on its own card only', async () => {
  const other = work({ id: '|b', name: 'b', focused: false, title: 'Other' })
  const view = await mount(panel, { host: mockHost({ requests: { 'epics.get': workModel([work(), other]), 'session.open': { opened: false, reason: 'No such session.' } } as never }) })
  await view.press({ type: 'Link', text: 'Open session' })
  assert.equal(view.findAll({ type: 'Text', text: 'No such session.' }).length, 1)
  await view.unmount()
})

test('an orchestrator that waits shows its question and opens', async () => {
  const m = epicAtWork()
  m.workspaces[0].agent = agent('Needs you', { message: 'Merge #1105 now?' })
  const calls: unknown[] = []
  const view = await boot(m, calls)
  assert.ok(view.find({ type: 'Callout', text: /orchestrator needs you/ }))
  assert.ok(view.find({ type: 'Text', text: 'Merge #1105 now?' }))
  await view.press({ type: 'Link', text: 'Open session' })
  assert.deepEqual(calls, [{ kind: 'workspace', workspaceId: m.workspaces[0].id }])
  await view.unmount()
})

test('a host that does not answer says so, and never "No activity yet"', async () => {
  const view = await boot(workModel([], { workspacesError: { lastReadAt: null } }))
  assert.ok(view.find({ type: 'Callout', text: /Couldn't reach Orca/ }))
  assert.ok(!text(view).includes('No activity yet'))
  await view.unmount()
})

test("a session's own to-do list shows its count and the step it is on, and opens to every step", async () => {
  const view = await boot(workModel([work({ steps: todo() })]))
  assert.deepEqual(view.errors, [])
  assert.equal(view.find({ type: 'Progress' })?.props.label, '1 of 3 steps done')
  assert.ok(view.find({ type: 'Text', text: 'Now: Measure the checkout time' }))
  assert.equal(view.find({ type: 'Link', text: 'Ask for a to-do list' }), null)
  await view.press({ type: 'Link', text: 'Show 3 steps' })
  assert.deepEqual(view.findAll({ type: 'ListItem' }).map((i) => i.props.title), ['Draw both layouts', 'Measure the checkout time', 'Write the comparison'])
  await view.unmount()
})

test('a session with no list can be asked for one, but not while it waits for you or when the worker says it has a run', async () => {
  const asked: unknown[] = []
  const view = await mount(panel, { host: mockHost({ requests: { 'epics.get': workModel([work({ todo: 'ask' })]), 'steps.ask': (i: unknown) => (asked.push(i), { sent: false, reason: 'The session waits for you. Answer it first.' }) } as never }) })
  await view.press({ type: 'Link', text: 'Ask for a to-do list' })
  assert.deepEqual(asked, [{ workspaceId: work().id }])
  assert.ok(view.find({ type: 'Text', text: 'Not sent. The session waits for you. Answer it first.' }))
  await view.unmount()
  const sent = await boot(workModel([work({ todo: 'asked' })]))
  assert.ok(sent.find({ type: 'Text', text: /^Asked for a to-do list/ }))
  assert.ok(sent.find({ type: 'Link', text: 'Ask again' }))
  await sent.unmount()
  for (const w of [work(), work({ todo: 'ask', agent: agent('Needs you') })]) {
    const none = await boot(workModel([w]))
    assert.equal(none.find({ type: 'Link', text: /to-do list/ }), null)
    await none.unmount()
  }
})
