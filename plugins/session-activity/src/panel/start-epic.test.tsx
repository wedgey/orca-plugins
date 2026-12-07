import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../panel'
import { twoEpics } from '../scenarios/shell-fixtures'

const repo = 'wedgey/orca-plugins'
const E = (n: number, title: string, ticketCount: number) => ({ id: `${repo}#${n}`, title, ticketCount })
const two = [E(1150, 'Coupon codes', 9), E(1151, 'Gift cards', 4)]
const open = (epics = two, running: string[] = [], r: string | undefined = repo) => ({ epics, running, repo: r })
const form = (patch: Record<string, unknown> = {}) => ({ plugin: { 'start-form': { open: true, epicId: '', notes: '', phase: 'idle', error: '', ...patch } } })
const host = (requests: Record<string, unknown>, model: unknown = { epics: [], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] }) =>
  mockHost({ requests: { 'epics.get': model, 'settings.skill': { skill: 'run-epic' }, ...requests } as never })

test('the form lists the open epics, skill line and an always-enabled Start epic', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open() }), persisted: form() })
  assert.deepEqual(view.errors, [])
  assert.ok(view.find({ type: 'Select' }))
  assert.ok(view.find({ type: 'Textarea' }))
  assert.ok(view.find({ type: 'Text', text: /Skill: run-epic \(from settings\)/ }))
  assert.ok(view.find({ type: 'Button', text: 'Start epic' }))
  await view.unmount()
})

test('no skill set says so', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open(), 'settings.skill': { skill: null } }), persisted: form() })
  assert.ok(view.find({ type: 'Text', text: /Skill: none/ }))
  await view.unmount()
})

test('one offered epic is preselected', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open([two[0]]) }), persisted: form() })
  assert.equal(view.find({ type: 'Select' })?.props.value, `${repo}#1150`)
  assert.ok(view.find({ text: /9 tickets/ }))
  await view.unmount()
})

test('running epics are named and not offered', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open(two, [`${repo}#1150`, `${repo}#1151`]) }), persisted: form() })
  assert.ok(view.find({ type: 'Text', text: /no open epics/ }))
  await view.unmount()
  const v2 = await mount(panel, { host: host({ 'epics.open': open([...two, E(1152, 'Wishlists', 2)], [`${repo}#1150`]) }), persisted: form() })
  assert.ok(v2.find({ text: /#1150 is already running here/ }))
  const opts = v2.find({ type: 'Select' })?.props.options as { value: string }[]
  assert.deepEqual(opts.map((o) => o.value), [`${repo}#1151`, `${repo}#1152`])
  await v2.unmount()
})

test('a model epic that has ended is still offered, and starting it is not undone by a model post', async () => {
  const model = twoEpics()
  model.epics[0] = { ...model.epics[0], id: `${repo}#1150`, end: 'done' } as never
  const view = await mount(panel, { host: host({ 'epics.open': open(two, []) }, model), persisted: form({ epicId: `${repo}#1150`, phase: 'error', error: 'x' }) })
  assert.equal((view.find({ type: 'Select' })?.props.options as unknown[]).length, 2)
  assert.equal((view.persisted.plugin['start-form'] as { phase: string }).phase, 'error')
  await view.unmount()
})

test('no open epics says so, with Cancel and an Open GitHub link', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open([]) }, twoEpics()), persisted: form() })
  assert.ok(view.find({ type: 'Text', text: /no open epics in wedgey\/orca-plugins/ }))
  assert.ok(view.find({ type: 'Link', text: 'Open GitHub' }))
  assert.ok(view.find({ type: 'Button', text: 'Cancel' }))
  await view.unmount()
})

test('a missing GitHub CLI says to install it', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': { error: 'not_found', reason: 'x' } }), persisted: form() })
  assert.ok(view.find({ type: 'Text', text: 'Install the GitHub CLI (gh) on this computer to run an epic.' }))
  await view.unmount()
})

test('a load failure offers Try again', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': { error: 'failed', reason: 'boom' } }), persisted: form() })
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

test('a starting form shows the spinner and the epic it started', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open() }), persisted: form({ epicId: `${repo}#1999`, phase: 'starting' }) })
  assert.equal(view.find({ type: 'Spinner' })?.props.label, 'Starting epic #1999…')
  assert.ok(view.find({ type: 'Button', text: 'Cancel' }))
  assert.ok(view.find({ text: /Opening the orchestrator session/ }))
  await view.unmount()
})

test('a start the closed panel lost is cleared once the epic is running', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open(two, [`${repo}#1150`]) }), persisted: form({ epicId: `${repo}#1150`, phase: 'starting', since: Date.now() }) })
  assert.equal((view.persisted.plugin['start-form'] as { phase: string }).phase, 'idle')
  await view.unmount()
})

test('a start older than two minutes is reset on mount', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open() }), persisted: form({ epicId: `${repo}#1150`, phase: 'starting', since: Date.now() - 200_000 }) })
  assert.equal((view.persisted.plugin['start-form'] as { phase: string }).phase, 'idle')
  await view.unmount()
})

test('another failure reason is shown alone, without the launch wording', async () => {
  const view = await mount(panel, {
    host: host({ 'epics.open': open([two[0]]), 'epic.start': { error: 'no_workspace', reason: "Open a workspace of the epic's repo first." } }),
    persisted: form()
  })
  await view.press({ type: 'Button', text: 'Start epic' })
  assert.ok(view.find({ text: /^Open a workspace of the epic's repo first\.$/ }))
  await view.unmount()
})

test('a double press sends one epic.start', async () => {
  const calls: unknown[] = []
  const view = await mount(panel, { host: host({ 'epics.open': open([two[0]]), 'epic.start': (i: unknown) => (calls.push(i), { started: true }) }), persisted: form() })
  await Promise.all([view.press({ type: 'Button', text: 'Start epic' }), view.press({ type: 'Button', text: 'Start epic' }).catch(() => undefined)])
  assert.equal(calls.length, 1)
  await view.unmount()
})

test('a start younger than the window stays starting on mount', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open() }), persisted: form({ epicId: `${repo}#1150`, phase: 'starting', since: Date.now() - 90_000 }) })
  assert.equal((view.persisted.plugin['start-form'] as { phase: string }).phase, 'starting')
  await view.unmount()
})

const phaseOf = (v: { persisted: { plugin: Record<string, unknown> } }) => (v.persisted.plugin['start-form'] as { phase: string }).phase
const modelWith = (patch: Record<string, unknown>) => {
  const m = twoEpics()
  m.epics[0] = { ...m.epics[0], id: `${repo}#1150`, ...patch } as never
  return m
}

test('a model post clears a start only when the epic runs under an orchestrator', async () => {
  const persisted = form({ epicId: `${repo}#1150`, phase: 'error', error: 'x' })
  const view = await mount(panel, { host: host({ 'epics.open': open() }), persisted })
  await view.post('epics.changed', modelWith({ end: 'done', hasOrchestrator: true }))
  assert.equal(phaseOf(view), 'error')
  await view.post('epics.changed', modelWith({ end: 'running', hasOrchestrator: false }))
  assert.equal(phaseOf(view), 'error')
  await view.post('epics.changed', modelWith({ end: 'running', hasOrchestrator: true }))
  assert.equal(phaseOf(view), 'idle')
  await view.unmount()
})

test('a start still shows after a reload of the panel with no epic', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open() }), persisted: form({ open: true, epicId: `${repo}#1150`, phase: 'starting', since: Date.now() }) })
  assert.equal(view.find({ type: 'Spinner' })?.props.label, 'Starting epic #1150…')
  await view.unmount()
})

test('a failed start saves the form as open, so a reload keeps the card', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open([two[0]]), 'epic.start': { error: 'launch_failed', reason: 'x' } }) })
  await view.press({ type: 'Button', text: 'Start epic' })
  await view.press({ type: 'Button', text: 'Start epic' })
  const saved = view.persisted.plugin['start-form'] as { open: boolean; phase: string }
  assert.deepEqual([saved.phase, saved.open], ['error', true])
  await view.unmount()
})

test('Cancel on a starting form resets it', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open([]) }, twoEpics()), persisted: form({ epicId: `${repo}#1150`, phase: 'starting', since: Date.now(), notes: 'n' }) })
  await view.press({ type: 'Button', text: 'Cancel' })
  assert.equal(phaseOf(view), 'idle')
  await view.unmount()
})

test('Cancel closes and resets the card', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open([]) }, twoEpics()), persisted: form({ notes: 'x' }) })
  await view.press({ type: 'Button', text: 'Cancel' })
  assert.equal(view.find({ type: 'Card', text: /Start epic/ }), null)
  assert.equal((view.persisted.plugin['start-form'] as { notes: string }).notes, '')
  await view.unmount()
})
