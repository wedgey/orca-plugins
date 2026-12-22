import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../panel'
import { readFileSync } from 'node:fs'
import { epicWith, rows, ticketRow } from '../scenarios/ticket-row'
import type { Model } from '../model/types'

const served = (model: unknown, extra: Record<string, unknown> = {}) => mockHost({ requests: { 'epics.get': model, 'session.open': { opened: true }, ...extra } as never })
const one = (name: string, open: boolean) => {
  const t = rows[name]
  return mount(panel, { host: served({ epics: [epicWith([t])], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }), persisted: { plugin: { 'open-tickets': { [t.id]: open } } } })
}

test('a folded row shows id, title, one line and the Badge to the right', async () => {
  const view = await one('merged', false)
  assert.deepEqual(view.errors, [])
  const c = view.find({ type: 'Collapsible', text: /#1104 Order list page/ })
  assert.ok(c)
  assert.ok(view.find({ type: 'Badge', text: 'Merged' }))
  assert.ok(view.find({ type: 'Text', text: /merged 41 min ago/ }) ?? c.text?.includes('merged 41 min ago'))
  await view.unmount()
})

test('an open row keeps one Badge on the title row, a links row first and Details last', async () => {
  const view = await one('failed', true)
  assert.deepEqual(view.errors, [])
  assert.equal(view.findAll({ type: 'Badge', text: 'Failed' }).length, 1)
  assert.equal(view.find({ type: 'Link', text: '#1112 on GitHub' }), null)
  assert.ok(view.find({ type: 'Link', text: 'Issue' }))
  assert.ok(view.find({ type: 'Link', text: 'PR #1117' }))
  assert.equal(view.find({ type: 'Text', text: '2 checks failing' })?.props.tone, 'danger')
  assert.equal(view.find({ type: 'Collapsible', text: /#1112/ })?.props.description, 'Retry 1 of 1 · 2 checks failing', 'the retry is not on the links row')
  assert.ok(view.find({ type: 'Link', text: 'Open lane session' }))
  const order = ['"Issue"', 'PR #1117', 'Seed script times out', 'Open lane session', '"Details"'].map((s) => JSON.stringify(view.tree()).indexOf(s))
  assert.ok(order.every((i) => i >= 0), JSON.stringify(order))
  assert.deepEqual([...order].sort((a, b) => a - b), order)
  await view.unmount()
})

test('an open row keeps line 2 when the body does not repeat it', async () => {
  for (const [name, line] of [['running', 'last activity 1 min ago'], ['merged', 'merged 41 min ago'], ['needs-you', 'asked 6 min ago · keeps its lane while it waits']]) {
    const view = await one(name, true)
    assert.equal(view.find({ type: 'Collapsible', text: new RegExp(`#${rows[name].number}`) })?.props.description, line, name)
    await view.unmount()
  }
  const view = await one('in-review-two-prs', true)
  assert.equal(view.find({ type: 'Collapsible', text: /#1105/ })?.props.description, 'Reviewer: Changes requested (2)', 'the links row says only "Changes requested"')
  await view.unmount()
})

test('Details holds the KeyValue and opens on its own', async () => {
  const view = await one('running', true)
  const details = view.find({ type: 'Collapsible', text: /^Details/ }) ?? view.findAll({ type: 'Collapsible' }).find((c) => c.props.title === 'Details')
  assert.ok(details)
  assert.equal(details.props.open, false)
  await view.toggle({ type: 'Collapsible', text: /Details/ })
  assert.equal((view.persisted.plugin['open-details'] as Record<string, boolean>)[rows.running.id], true)
  assert.ok(view.find({ type: 'KeyValue', text: /wedgey\/1106-order-totals/ }))
  await view.unmount()
})

test('Open lane session asks the worker for that ticket\'s lane', async () => {
  const calls: unknown[] = []
  const t = rows.stuck
  const view = await mount(panel, { host: served({ epics: [epicWith([t])], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }, { 'session.open': (i: unknown) => (calls.push(i), { opened: true }) }), persisted: { plugin: { 'open-tickets': { [t.id]: true } } } })
  await view.press({ type: 'Link', text: 'Open lane session' })
  assert.deepEqual(calls, [{ kind: 'lane', ticketId: rows.stuck.id }])
  await view.unmount()
})

test('Open lane session shows the reason when the worker says no, and when the request fails', async () => {
  const t = rows.stuck
  const persisted = { plugin: { 'open-tickets': { [t.id]: true } } }
  let view = await mount(panel, { host: served({ epics: [epicWith([t])], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }, { 'session.open': () => ({ opened: false, reason: 'That lane session has ended.' }) }), persisted })
  await view.press({ type: 'Link', text: 'Open lane session' })
  assert.ok(view.find({ type: 'Text', text: /That lane session has ended\./ }))
  await view.unmount()
  view = await mount(panel, { host: served({ epics: [epicWith([t])], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }, { 'session.open': () => { throw new Error('worker is down') } }), persisted })
  await view.press({ type: 'Link', text: 'Open lane session' })
  assert.ok(view.find({ type: 'Text', text: "Couldn't open the lane session." }))
  await view.unmount()
})

test('the first try note shows while a retry runs; blockers link; two PRs list newest first', async () => {
  let view = await one('retry-running', true)
  assert.ok(view.find({ type: 'Text', text: 'First try failed: Seed script times out after 120 s on the CI runner.' }))
  await view.unmount()
  view = await one('blocked', true)
  assert.ok(view.find({ type: 'Link', text: '#1105' }) && view.find({ type: 'Link', text: '#1106' }))
  assert.equal(view.find({ type: 'KeyValue' }), null)
  await view.unmount()
  view = await one('in-review-two-prs', true)
  const prs = view.findAll({ type: 'Link', text: /^PR #111[68]$/ }).map((l) => l.text)
  assert.deepEqual(prs, ['PR #1118', 'PR #1116'])
  await view.unmount()
})

test('toggling a row writes the open map', async () => {
  const view = await one('needs-you', false)
  await view.toggle({ type: 'Collapsible', text: /#1107/ })
  assert.equal((view.persisted.plugin['open-tickets'] as Record<string, boolean>)[rows['needs-you'].id], true)
  assert.ok(view.find({ type: 'Link', text: 'Issue' }))
  await view.unmount()
})

test('rows draw from the real model dump', async () => {
  const view = await mount(panel, { host: served(JSON.parse(readFileSync(new URL('../../test/model-dump-epic-11.json', import.meta.url), 'utf8')) as Model) })
  assert.deepEqual(view.errors, [])
  assert.ok(view.find({ type: 'Collapsible', text: /#13 Ticket row and every state/ }))
  assert.ok(view.find({ type: 'Badge', text: 'Blocked' }))
  await view.unmount()
})

test('the title Box grows from zero width, so a long title shrinks beside the Badge', async () => {
  const view = await one('merged', false)
  const box = view.find({ type: 'Box', text: /#1104 Order list page/ })
  assert.deepEqual([box?.props.grow, box?.props.width, box?.props.minWidth], [true, '0%', 180])
  await view.unmount()
})

test('#1103 counts 9 tickets in every row scenario, drawn or not', async () => {
  for (const [name, s] of Object.entries(ticketRow)) assert.equal((s.requests!['epics.get'] as Model).epics[0].counts.total, 9, name)
  const view = await one('needs-you', true)
  assert.equal(view.find({ type: 'Progress' })?.props.label, '0 of 9 merged')
  await view.unmount()
})

test('a canceled row shows a grey Canceled badge and its Jira status, not Merged', async () => {
  const t = { ...rows.merged, state: 'Canceled' as const, status: 'Closed - Canceled', prs: [] }
  const view = await mount(panel, { host: served({ epics: [epicWith([t])], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }) })
  assert.deepEqual(view.errors, [])
  const badge = view.find({ type: 'Badge', text: 'Canceled' })
  assert.equal(badge?.props.tone, 'neutral')
  assert.equal(view.find({ type: 'Badge', text: 'Merged' }), null)
  assert.equal(view.find({ type: 'Collapsible', text: /#1104 Order list page/ })?.props.description, 'Closed - Canceled')
  await view.unmount()
})

test('a ticket shows its subtasks as an epic shows its tickets: the count, and each with its state, link and PR', async () => {
  const folded = await one('subtasks', false)
  assert.match(String(folded.find({ type: 'Collapsible', text: /#1106/ })?.props.description), / · 1 of 3 subtasks done$/)
  await folded.unmount()
  const view = await one('subtasks', true)
  assert.deepEqual(view.errors, [])
  assert.ok(view.findAll({ type: 'Progress' }).some((p) => p.props.label === '1 of 3 subtasks done' && p.props.value === 33))
  assert.deepEqual(view.findAll({ type: 'ListItem' }).map((i) => i.props.title), ['#1121 Query the totals', '#1122 Draw the chart', '#1123 Empty state', '#1124 Export to CSV'])
  assert.ok(view.find({ type: 'Badge', text: 'Doing' }))
  assert.ok(view.find({ type: 'Link', text: 'PR #1130' }))
  await view.unmount()
})
