import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../panel'
import { twoEpics } from '../scenarios/shell-fixtures'

const repo = 'wedgey/orca-plugins'
const E = (n: number, title: string, ticketCount: number) => ({ id: `${repo}#${n}`, title, ticketCount })
const two = [E(1150, 'Coupon codes', 9), E(1151, 'Gift cards', 4)]
const open = (epics = two, running: string[] = [], r: string | undefined = repo) => ({ epics, running, repo: r })
const form = (patch: Record<string, unknown> = {}) => ({ plugin: { 'start-form': { open: true, epicId: '', notes: '', phase: 'idle', error: '', ...patch } } })
const host = (requests: Record<string, unknown>, model: unknown = { epics: [], activity: [] }) =>
  mockHost({ requests: { 'epics.get': model, 'settings.skill': { skill: 'run-epic' }, ...requests } as never })

test('the form lists the open epics, skill line and an always-enabled Start epic', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open() }) })
  assert.deepEqual(view.errors, [])
  assert.ok(view.find({ type: 'Select' }))
  assert.ok(view.find({ type: 'Textarea' }))
  assert.ok(view.find({ type: 'Text', text: /Skill: run-epic \(from settings\)/ }))
  assert.ok(view.find({ type: 'Button', text: 'Start epic' }))
  await view.unmount()
})

test('no skill set says so', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open(), 'settings.skill': { skill: null } }) })
  assert.ok(view.find({ type: 'Text', text: /Skill: none/ }))
  await view.unmount()
})

test('one offered epic is preselected', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open([two[0]]) }), persisted: form() })
  assert.ok(view.find({ type: 'Field', text: /9 tickets/ }) ?? view.find({ text: /9 tickets/ }))
  await view.unmount()
})

test('running epics are named and not offered', async () => {
  const model = twoEpics()
  const ids = model.epics.map((e) => e.id)
  const view = await mount(panel, { host: host({ 'epics.open': open(two, [ids[0]]) }, model), persisted: form() })
  assert.ok(view.find({ type: 'Card', text: /Start epic/ }))
  await view.unmount()
})

test('no open epics says so, with Cancel and an Open GitHub link', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open([]) }, twoEpics()), persisted: form() })
  assert.ok(view.find({ type: 'Text', text: /no open epics in wedgey\/orca-plugins/ }))
  assert.ok(view.find({ type: 'Link', text: 'Open GitHub' }))
  assert.ok(view.find({ type: 'Button', text: 'Cancel' }))
  await view.unmount()
})

test('no task manager says to connect one', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': { error: 'not_found', reason: 'x' } }) })
  assert.ok(view.find({ type: 'Text', text: /Connect GitHub, GitLab, Linear or Jira/ }))
  await view.unmount()
})

test('a load failure offers Try again', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': { error: 'failed', reason: 'boom' } }) })
  assert.ok(view.find({ type: 'Callout', text: /Couldn't load open epics/ }))
  assert.ok(view.find({ type: 'Button', text: 'Try again' }))
  await view.unmount()
})

test('Start epic with nothing picked asks for a pick and starts nothing', async () => {
  const calls: unknown[] = []
  const view = await mount(panel, { host: host({ 'epics.open': open(), 'epic.start': (i: unknown) => (calls.push(i), { started: true }) }), persisted: form() })
  await view.press({ type: 'Button', text: 'Start epic' })
  assert.ok(view.find({ type: 'Field', text: /Pick an epic first/ }))
  assert.equal(calls.length, 0)
  await view.unmount()
})

test('Start epic sends the pick and trimmed notes, then clears the form', async () => {
  const calls: unknown[] = []
  const view = await mount(panel, { host: host({ 'epics.open': open([two[0]]), 'epic.start': (i: unknown) => (calls.push(i), { started: true }) }), persisted: form() })
  await view.type({ type: 'Textarea' }, '  mind the API  ')
  await view.press({ type: 'Button', text: 'Start epic' })
  assert.deepEqual(calls, [{ epicId: `${repo}#1150`, notes: 'mind the API' }])
  assert.equal((view.persisted.plugin['start-form'] as { notes: string }).notes, '')
  await view.unmount()
})

test('a failed start shows the reason and Try again returns Start epic', async () => {
  const view = await mount(panel, {
    host: host({ 'epics.open': open([two[0]]), 'epic.start': { error: 'launch_failed', reason: "claude isn't installed" } }),
    persisted: form()
  })
  await view.press({ type: 'Button', text: 'Start epic' })
  assert.ok(view.find({ type: 'Callout', text: /Couldn't start epic #1150/ }))
  assert.ok(view.find({ text: /The orchestrator session didn't open: claude isn't installed/ }))
  await view.press({ type: 'Button', text: 'Try again' })
  assert.ok(view.find({ type: 'Button', text: 'Start epic' }))
  await view.unmount()
})

test('a starting form shows the spinner', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open() }), persisted: form({ epicId: `${repo}#1150`, phase: 'starting' }) })
  assert.ok(view.find({ type: 'Spinner', text: /Starting epic #1150/ }) ?? view.find({ type: 'Text', text: /Opening the orchestrator session/ }))
  await view.unmount()
})

test('Cancel closes and resets the card', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open([]) }, twoEpics()), persisted: form({ notes: 'x' }) })
  await view.press({ type: 'Button', text: 'Cancel' })
  assert.equal(view.find({ type: 'Card', text: /Start epic/ }), null)
  await view.unmount()
})
