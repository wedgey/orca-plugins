import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../panel'
import type { Model } from '../model/types'
import { allMerged, doneB, endedB, endedFailed, epicEnd, mergeReady, readError } from '../scenarios/epic-end'
import { epicA } from '../scenarios/shell-fixtures'

const open = (id: string) => ({ plugin: { 'open-epics': { [id]: true } } })
const served = (model: Model | (() => Model), extra: Record<string, unknown> = {}) =>
  mockHost({ requests: { 'epics.get': model, 'session.open': { opened: true }, ...extra } as never })
const model = (...epics: Model['epics']): Model => ({ epics, activity: [] })

test('all merged: a success Callout, Remove from panel and its helper', async () => {
  const view = await mount(panel, { host: served(model(allMerged())) })
  assert.deepEqual(view.errors, [])
  const c = view.find({ type: 'Callout', text: /#1103 is done\. All 9 tickets are merged\./ })
  assert.ok(c)
  assert.deepEqual([c.props.tone, c.props.icon], ['success', 'check'])
  assert.ok(view.find({ type: 'Button', text: 'Remove from panel' }))
  assert.ok(view.find({ type: 'Text', text: "This doesn't change the epic in GitHub." }))
  await view.unmount()
})

test('merge-ready: one Link per PR, PR number then ticket number, to the PR url', async () => {
  const view = await mount(panel, { host: served(model(mergeReady())) })
  assert.deepEqual(['tone', 'icon'].map((k) => view.find({ type: 'Callout' })!.props[k]), ['neutral', 'info'])
  assert.ok(view.find({ type: 'Callout', text: /ready to merge/ }) && !view.find({ type: 'Callout', text: /ready to merge/ })!.props.title, 'the sentence is body text')
  assert.ok(view.find({ type: 'Text', text: '#1103 is ready to merge. Merge the 2 PRs and the orchestrator closes the epic.' }))
  const link = view.find({ type: 'Link', text: 'PR #1116 · #1105' })
  assert.ok(link && view.find({ type: 'Link', text: 'PR #1119 · #1104' }))
  assert.equal(JSON.stringify(view.tree()).includes('https://github.com/wedgey/orca-plugins/pull/1116'), true)
  assert.ok(view.find({ type: 'Button', text: 'Remove from panel' }))
  await view.unmount()
})

test('ended with a failure: the failed ticket, its lane session and its PR', async () => {
  const calls: unknown[] = []
  const view = await mount(panel, { host: served(model(endedFailed()), { 'session.open': (i: unknown) => (calls.push(i), { opened: true }) }) })
  const c = view.find({ type: 'Callout', text: /#1103 ended: 8 of 9 merged, #1112 failed\./ })!
  assert.ok(c)
  assert.deepEqual([c.props.tone, c.props.icon], ['warning', 'warning'])
  assert.ok(view.find({ type: 'Link', text: 'PR #1117' }))
  await view.press({ type: 'Link', text: 'Open lane session' })
  assert.deepEqual(calls, [{ kind: 'lane', ticketId: 'wedgey/orca-plugins#1112' }])
  assert.ok(view.find({ type: 'Button', text: 'Remove from panel' }))
  await view.unmount()
})

test('a failed ticket with no session and no PR shows neither link', async () => {
  const e = endedFailed()
  e.tickets = e.tickets.map((t) => (t.number === 1112 ? { ...t, hasSession: false, prs: [] } : t))
  const view = await mount(panel, { host: served(model(e)) })
  assert.equal(view.find({ type: 'Link', text: 'Open lane session' }), null)
  assert.equal(view.find({ type: 'Link', text: /^PR #/ }), null)
  await view.unmount()
})

test('stopped: the Callout says so and the folded title takes "· stopped"', async () => {
  const stopped = { ...allMerged(), end: 'stopped' as const }
  let view = await mount(panel, { host: served(model(stopped)) })
  assert.ok(view.find({ type: 'Callout', text: /#1103 stopped: 9 of 9 merged\./ }))
  await view.unmount()
  view = await mount(panel, { host: served(model(epicA(), { ...doneB(), end: 'stopped' })) })
  assert.ok(view.find({ type: 'Collapsible', text: /#1140 Cart undo changes · stopped/ }))
  await view.unmount()
})

test('a running epic has no end Callout', async () => {
  const view = await mount(panel, { host: served(model(epicA())) })
  assert.equal(view.find({ type: 'Button', text: 'Remove from panel' }), null)
  await view.unmount()
})

test('a done epic folds under a running one with " · done", and opens to its Callout', async () => {
  const done = doneB()
  let view = await mount(panel, { host: served(model(done, epicA())) })
  assert.deepEqual(view.errors, [])
  const titles = JSON.stringify(view.tree())
  assert.ok(titles.indexOf('#1103 Order history') < titles.indexOf('#1140 Cart undo changes · done'), 'finished epics come last whatever their start')
  assert.ok(view.find({ type: 'Collapsible', text: /#1140 Cart undo changes · done/ }))
  assert.ok(view.find({ type: 'Collapsible', text: /3 of 3 merged/ }))
  assert.equal(view.find({ type: 'Collapsible', text: /#1140 Cart undo changes · done.*lanes active/ }), null, 'a finished epic has no lanes line')
  assert.equal(view.find({ type: 'Button', text: 'Remove from panel' }), null, 'folded')
  await view.unmount()
  view = await mount(panel, { host: served(model(epicA(), done)), persisted: open(done.id) })
  assert.ok(view.find({ type: 'Callout', text: /#1140 is done\. All 3 tickets are merged\./ }))
  assert.ok(view.find({ type: 'Button', text: 'Remove from panel' }))
  await view.unmount()
})

test('an ended epic folds as " · ended", on the Lanes tab too', async () => {
  const view = await mount(panel, { host: served(model(epicA(), endedB())), persisted: { plugin: { tab: 'lanes' } } })
  assert.ok(view.find({ type: 'Text', text: '#1140 Cart undo changes · ended' }))
  assert.ok(view.find({ type: 'Text', text: '2 of 3 merged' }) && !view.find({ type: 'Text', text: /#1140.*lanes active|^2 of 3 merged · / }), 'no lanes line for a finished epic')
  await view.unmount()
})

test('Remove from panel asks the worker, then the panel reads the epics again', async () => {
  let current = model(allMerged())
  const calls: unknown[] = []
  const view = await mount(panel, { host: served(() => current, { 'epic.remove': (i: unknown) => (calls.push(i), (current = model()), { removed: true }) }) })
  await view.press({ type: 'Button', text: 'Remove from panel' })
  assert.deepEqual(calls, [{ epicId: 'wedgey/orca-plugins#1103' }])
  assert.equal(view.find({ type: 'Button', text: 'Remove from panel' }), null)
  await view.unmount()
})

test('a rejected remove leaves the button to press again', async () => {
  const view = await mount(panel, { host: served(model(allMerged()), { 'epic.remove': () => { throw new Error('storage full') } }) })
  await view.press({ type: 'Button', text: 'Remove from panel' })
  assert.ok(view.find({ type: 'Button', text: 'Remove from panel' }))
  await view.unmount()
})

test('read error: the age comes from the last good read, rows keep their times, Try again reads again', async () => {
  let current = model(readError())
  const calls: unknown[] = []
  const view = await mount(panel, { persisted: { plugin: { 'open-tickets': Object.fromEntries(readError().tickets.map((t) => [t.id, true])) } }, host: served(() => current, { 'epics.refresh': (i: unknown) => (calls.push(i), (current = model(epicA())))}) })
  assert.deepEqual(view.errors, [])
  const c = view.find({ type: 'Callout', text: /Couldn't reach GitHub\. Showing data from 4 min ago\./ })!
  assert.ok(c)
  assert.ok(!c.props.title && view.find({ type: 'Text', text: "Couldn't reach GitHub. Showing data from 4 min ago." }), 'the sentence is body text')
  assert.deepEqual([c.props.tone, c.props.icon], ['warning', 'warning'])
  assert.ok(view.find({ text: /asked 6 min/ }), 'rows keep the asked time')
  await view.press({ type: 'Button', text: 'Try again' })
  assert.equal(calls.length, 1)
  assert.equal(view.find({ type: 'Button', text: 'Try again' }), null)
  await view.unmount()
})

test('a read error before any good read says no age, and an Orca error names Orca', async () => {
  const none = { ...readError(), lastReadAt: null, tickets: epicA().tickets }
  let view = await mount(panel, { host: served(model(none)) })
  assert.ok(view.find({ type: 'Callout', text: /Couldn't reach GitHub\./ }))
  assert.equal(view.find({ type: 'Callout', text: /Showing data/ }), null)
  await view.unmount()
  view = await mount(panel, { host: served(model({ ...readError(), readError: { source: 'orca', message: 'x' } })) })
  assert.ok(view.find({ type: 'Callout', text: /Couldn't reach Orca\./ }))
  await view.unmount()
})

test('the eight scenarios are named', () => {
  assert.deepEqual(Object.keys(epicEnd).sort(), ['end-all-merged', 'end-done-open', 'end-ended-folded', 'end-failed', 'end-folded-done', 'end-merge-ready', 'end-stopped', 'read-error'])
})

test('a failed Open lane session inside the end Callout shows its reason as text, not a nested Callout', async () => {
  const view = await mount(panel, { host: served(model(endedFailed()), { 'session.open': { opened: false, reason: 'That lane session has ended.' } }) })
  const before = view.findAll({ type: 'Callout' }).length
  await view.press({ type: 'Link', text: 'Open lane session' })
  assert.ok(view.find({ type: 'Text', text: 'That lane session has ended.' }))
  assert.equal(view.findAll({ type: 'Callout' }).length, before)
  await view.unmount()
})

test('a failed press shows its reason only where it was pressed', async () => {
  const id = endedFailed().failed!.ticketId
  const view = await mount(panel, { host: served(model(endedFailed()), { 'session.open': { opened: false, reason: 'That lane session has ended.' } }), persisted: { plugin: { 'open-tickets': { [id]: true } } } })
  await view.press({ type: 'Link', text: 'Open lane session' })
  assert.equal(view.findAll({ type: 'Text', text: 'That lane session has ended.' }).length, 1)
  await view.unmount()
})
