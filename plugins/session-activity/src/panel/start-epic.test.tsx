import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../panel'
import { twoEpics } from '../scenarios/shell-fixtures'

/** The Start form's own tabs; the panel's tabs are Tickets, Lanes and Activity. */
const START_FORM = { type: 'Tab', text: 'Task' }

const repo = 'wedgey/orca-plugins'
const E = (n: number, title: string, ticketCount: number) => ({ id: `${repo}#${n}`, title, ticketCount })
const two = [E(1150, 'Coupon codes', 9), E(1151, 'Gift cards', 4)]
const open = (epics = two, running: string[] = [], r: string | undefined = repo) => ({ epics, running, repo: r })
const form = (patch: Record<string, unknown> = {}) => ({ plugin: { 'start-form': { open: true, epicId: '', notes: '', phase: 'idle', error: '', ...patch } } })
const host = (requests: Record<string, unknown>, model: unknown = { epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }) =>
  mockHost({ requests: { 'epics.get': model, 'settings.skill': { skill: 'run-epic' }, ...requests } as never })

test('the form lists the open epics under the Epic tab, with no skill line while a skill is set, and an always-enabled Start', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open() }), persisted: form() })
  assert.deepEqual(view.errors, [])
  assert.ok(view.find({ type: 'Tabs' }))
  assert.ok(view.find({ type: 'Select' }))
  assert.ok(view.find({ type: 'Textarea' }))
  assert.equal(view.find({ type: 'Text', text: /Skill:/ }), null)
  assert.ok(view.find({ type: 'Button', text: 'Start' }))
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
  assert.ok(v2.find({ text: /#1150 already runs in this workspace\./ }))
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
  await view.press({ type: 'Button', text: 'Start' })
  assert.ok(view.find({ type: 'Field', text: /Pick an epic\./ }))
  assert.equal(calls.length, 0)
  await view.unmount()
})

test('Start epic sends the pick and trimmed notes, then clears the form', async () => {
  const calls: unknown[] = []
  const view = await mount(panel, { host: host({ 'epics.open': open([two[0]]), 'epic.start': (i: unknown) => (calls.push(i), { started: true }) }), persisted: form() })
  await view.type({ type: 'Textarea' }, '  mind the API  ')
  await view.press({ type: 'Button', text: 'Start' })
  assert.deepEqual(calls, [{ epicId: `${repo}#1150`, notes: 'mind the API' }])
  assert.equal((view.persisted.plugin['start-form'] as { notes: string }).notes, '')
  await view.unmount()
})

test('a failed start shows the reason above Start, which stays as the retry', async () => {
  const view = await mount(panel, {
    host: host({ 'epics.open': open([two[0]]), 'epic.start': { error: 'launch_failed', reason: "claude isn't installed" } }),
    persisted: form()
  })
  await view.press({ type: 'Button', text: 'Start' })
  assert.ok(view.find({ type: 'Callout', text: /Couldn't start #1150\./ }))
  assert.ok(view.find({ text: /The orchestrator session didn't open: claude isn't installed/ }))
  assert.equal(view.find({ type: 'Button', text: 'Try again' }), null)
  assert.ok(view.find({ type: 'Button', text: 'Start' }))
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
  await view.press({ type: 'Button', text: 'Start' })
  assert.ok(view.find({ text: /^Open a workspace of the epic's repo first\.$/ }))
  await view.unmount()
})

test('a double press sends one epic.start', async () => {
  const calls: unknown[] = []
  const view = await mount(panel, { host: host({ 'epics.open': open([two[0]]), 'epic.start': (i: unknown) => (calls.push(i), { started: true }) }), persisted: form() })
  await Promise.all([view.press({ type: 'Button', text: 'Start' }), view.press({ type: 'Button', text: 'Start' }).catch(() => undefined)])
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
  await view.press({ type: 'Button', text: 'Start' })
  await view.press({ type: 'Button', text: 'Start' })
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
  assert.equal(view.find(START_FORM), null)
  assert.equal((view.persisted.plugin['start-form'] as { notes: string }).notes, '')
  await view.unmount()
})

const I = (n: number, title: string) => ({ id: `${repo}#${n}`, title })
const issues = (list = [I(1171, 'Coupon total rounds down at checkout'), I(1172, 'Footer links open in the same tab')], running: string[] = []) => ({ issues: list, running, repo })
const tabbed = (tab: string, patch: Record<string, unknown> = {}) => form({ tab, issueId: '', text: '', ...patch })

test('the Issue tab picks an open issue and sends run.start; the helper names one session', async () => {
  const calls: unknown[] = []
  const view = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': issues(), 'run.start': (i: unknown) => (calls.push(i), { started: true }) }), persisted: tabbed('issue') })
  assert.deepEqual((view.find({ type: 'Select' })?.props.options as { label: string }[]).map((o) => o.label), ['#1171 Coupon total rounds down at checkout', '#1172 Footer links open in the same tab'])
  await view.select({ type: 'Select' }, `${repo}#1171`)
  assert.ok(view.find({ type: 'Field', text: /One session works the issue and opens one PR\./ }))
  await view.type({ type: 'Textarea', label: /Notes/ }, ' mind the API ')
  await view.press({ type: 'Button', text: 'Start' })
  assert.deepEqual(calls, [{ kind: 'issue', issueId: `${repo}#1171`, notes: 'mind the API' }])
  await view.unmount()
})

test('the Task tab sends the text; each tab keeps its own value and its own empty error', async () => {
  const calls: unknown[] = []
  const view = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': issues(), 'run.start': (i: unknown) => (calls.push(i), { started: true }) }), persisted: tabbed('task') })
  await view.press({ type: 'Button', text: 'Start' })
  assert.ok(view.find({ type: 'Field', text: /Describe the task\./ }))
  assert.equal(view.find({ type: 'Field', text: /One session works the task\./ }), null, 'the helper hides under the error')
  await view.select({ type: 'Tabs' }, 'issue')
  await view.press({ type: 'Button', text: 'Start' })
  assert.ok(view.find({ type: 'Field', text: /Pick an issue\./ }))
  await view.select({ type: 'Tabs' }, 'task')
  await view.type({ type: 'Textarea', label: 'Task' }, 'Update the README for release 0.3.5')
  await view.select({ type: 'Tabs' }, 'epic')
  await view.select({ type: 'Tabs' }, 'task')
  assert.equal(view.find({ type: 'Textarea', label: 'Task' })?.props.value, 'Update the README for release 0.3.5')
  await view.press({ type: 'Button', text: 'Start' })
  assert.deepEqual(calls, [{ kind: 'task', text: 'Update the README for release 0.3.5' }])
  await view.unmount()
})

test('an epic picked on the Issue tab is refused on the field; a failed launch sits above Start', async () => {
  const refuse = { error: 'invalid_issue', reason: 'This issue is an epic. Use the Epic tab.' }
  const view = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': issues(), 'run.start': refuse }), persisted: tabbed('issue', { issueId: `${repo}#1171` }) })
  await view.press({ type: 'Button', text: 'Start' })
  assert.ok(view.find({ type: 'Field', text: /This issue is an epic\. Use the Epic tab\./ }))
  assert.equal(view.find({ type: 'Callout' }), null)
  await view.unmount()
  const launch = { error: 'launch_failed', reason: 'Agent claude is not installed in this workspace.' }
  const v2 = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': issues(), 'run.start': launch }), persisted: tabbed('issue', { issueId: `${repo}#1171` }) })
  await v2.press({ type: 'Button', text: 'Start' })
  assert.ok(v2.find({ type: 'Callout', text: /Couldn't start #1171\..*Agent claude is not installed in this workspace\./ }))
  assert.ok(v2.find({ type: 'Button', text: 'Start' }))
  await v2.unmount()
})

test('a starting issue or task names what starts', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': issues() }), persisted: tabbed('issue', { issueId: `${repo}#1171`, phase: 'starting', since: Date.now() }) })
  assert.equal(view.find({ type: 'Spinner' })?.props.label, 'Starting #1171…')
  assert.ok(view.find({ text: /Opening the session/ }))
  await view.unmount()
  const v2 = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': issues() }), persisted: tabbed('task', { text: 'x', phase: 'starting', since: Date.now() }) })
  assert.equal(v2.find({ type: 'Spinner' })?.props.label, 'Starting the task…')
  await v2.unmount()
})

test('the issue list: failing with Try again, missing gh, and none open', async () => {
  let fail = true
  const view = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': () => (fail ? { error: 'failed', reason: 'gh: could not reach github.com' } : issues()) }), persisted: tabbed('issue') })
  assert.ok(view.find({ type: 'Callout', text: /Couldn't load open issues from GitHub\./ }))
  fail = false
  await view.press({ type: 'Button', text: 'Try again' })
  assert.ok(view.find({ type: 'Select' }))
  await view.unmount()
  const missing = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': { error: 'not_found', reason: 'x' } }), persisted: tabbed('issue') })
  assert.ok(missing.find({ type: 'Text', text: 'Install the GitHub CLI (gh) on this computer to run an issue.' }))
  await missing.unmount()
  const none = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': issues([], []) }), persisted: tabbed('issue') })
  assert.ok(none.find({ type: 'Text', text: 'There are no open issues in wedgey/orca-plugins.' }))
  await none.unmount()
})

test('a start of an issue the closed panel lost clears once the issue runs', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': issues(undefined, [`${repo}#1171`]) }), persisted: tabbed('issue', { issueId: `${repo}#1171`, phase: 'starting', since: Date.now() }) })
  assert.equal((view.persisted.plugin['start-form'] as { phase: string }).phase, 'idle')
  await view.unmount()
})

test('a form saved before the tabs opens on the Epic tab', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open([two[0]]), 'issues.open': issues() }), persisted: { plugin: { 'start-form': { open: true, epicId: '', notes: '', phase: 'idle', error: '' } } } })
  assert.equal(view.find({ type: 'Tabs' })?.props.value, 'epic')
  assert.ok(view.find({ text: /9 tickets, 3 at a time/ }))
  await view.unmount()
})

test('the tabs are disabled while a start is in flight', async () => {
  const view = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': issues() }), persisted: tabbed('issue', { issueId: `${repo}#1171`, phase: 'starting', since: Date.now() }) })
  assert.deepEqual(view.findAll({ type: 'Tab' }).map((t) => t.props.disabled), [true, true, true])
  await view.unmount()
  const idle = await mount(panel, { host: host({ 'epics.open': open(), 'issues.open': issues() }), persisted: tabbed('issue') })
  assert.deepEqual(idle.findAll({ type: 'Tab' }).map((t) => t.props.disabled), [false, false, false])
  await idle.unmount()
})
