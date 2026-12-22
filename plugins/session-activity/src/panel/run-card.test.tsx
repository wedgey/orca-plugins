import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../panel'
import type { Epic, Model, Run } from '../model/types'
import * as f from '../scenarios/run-fixtures'
import { epicA, activity } from '../scenarios/shell-fixtures'

const modelOf = (runs: Run[], epics: Epic[] = [], extra: Partial<Model> = {}): Model => ({ epics, runs, workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [], ...extra })
const boot = (runs: Run[], epics: Epic[] = [], opts: { persisted?: Record<string, unknown>; calls?: unknown[]; extra?: Partial<Model> } = {}) => {
  const calls = opts.calls ?? []
  const log = (name: string, out: unknown) => (i: unknown) => (calls.push([name, i]), out)
  return mount(panel, {
    host: mockHost({
      requests: {
        'epics.get': modelOf(runs, epics, opts.extra),
        'epics.refresh': log('epics.refresh', modelOf(runs, epics)),
        'session.open': log('session.open', { opened: true }),
        'run.remove': log('run.remove', { removed: true }),
        'reply.send': log('reply.send', { sent: true })
      } as never
    }),
    persisted: opts.persisted ? { plugin: opts.persisted } : undefined
  })
}
const text = (v: { tree(): unknown }) => JSON.stringify(v.tree())

test('one issue run: open, its Badge, age, links row, progress, Now, and steps behind Show 5 steps', async () => {
  const view = await boot([f.issueRun()])
  assert.deepEqual(view.errors, [])
  assert.ok(view.find({ type: 'Heading', text: 'Activity' }))
  assert.equal(view.find({ type: 'Tabs' }), null, 'no epic, no tabs')
  const card = view.find({ type: 'Collapsible', text: /^#1171/ })
  assert.equal(card?.props.title, '#1171')
  assert.ok(view.find({ type: 'Text', text: 'Coupon total rounds down at checkout' }), 'the whole title is in the body')
  assert.equal(card?.props.open, true)
  assert.equal(card?.props.description, 'active 1 min ago')
  assert.ok(view.find({ type: 'Badge', text: 'PR open' }))
  assert.ok(view.find({ type: 'Link', text: 'Issue' }))
  assert.ok(view.find({ type: 'Link', text: 'PR #1176' }))
  assert.equal(view.find({ type: 'Progress' })?.props.label, '2 of 5 steps done')
  assert.ok(view.find({ type: 'Text', text: 'Now: Fix rounding in cart totals · 4 min' }))
  assert.equal(view.find({ type: 'ListItem' }), null)
  await view.press({ type: 'Link', text: 'Show 5 steps' })
  assert.equal(view.findAll({ type: 'ListItem' }).length, 5)
  assert.equal(view.find({ type: 'ListItem', text: /Reproduce the rounding bug/ })?.props.icon, 'check')
  assert.ok(view.find({ type: 'Badge', text: 'Doing' }))
  assert.ok(view.find({ type: 'Badge', text: 'Blocked' }))
  assert.equal(view.find({ type: 'Badge', text: 'Done' }), null, 'Done rows have no Badge')
  assert.ok(text(view).includes('Waits for: Mark the PR ready for review'))
  assert.equal(view.find({ type: 'Text', text: /^Now:/ }), null, 'the Now line hides while the steps show')
  assert.ok(view.find({ type: 'KeyValue', label: 'Details' }))
  assert.ok(text(view).includes('22 min ago by Start'))
  await view.unmount()
})

test('Open session and Remove from panel send their requests', async () => {
  const log: unknown[] = []
  const view = await boot([f.taskFailed()], [], { calls: log })
  assert.ok(view.find({ type: 'Callout', text: /Run the e2e spec failed: Spec times out after 120 s\./ }))
  assert.equal(view.find({ type: 'Collapsible', text: /README/ })?.props.description, '2 min ago')
  await view.press({ type: 'Link', text: 'Open session' })
  await view.press({ type: 'Button', text: 'Remove from panel' })
  assert.deepEqual(log.slice(0, 2), [['session.open', { kind: 'run', runId: 'task:run_readme' }], ['run.remove', { runId: 'task:run_readme' }]])
  await view.unmount()
})

test('a needs-you issue: the reply box in the Callout sends with runId; a task without reply support offers Open session', async () => {
  const log: unknown[] = []
  const view = await boot([f.issueNeedsYou()], [], { calls: log })
  assert.equal(view.find({ type: 'Collapsible', text: /#1171/ })?.props.description, 'asked 2 min ago')
  assert.equal(view.find({ type: 'Text', text: /^Now:/ }), null)
  await view.press({ type: 'Button', text: 'Send reply' })
  assert.ok(view.find({ type: 'Text', text: 'Write a reply first' }))
  await view.type({ type: 'Textarea', label: 'Reply to #1171' }, 'Half up.')
  await view.press({ type: 'Button', text: 'Send reply' })
  assert.deepEqual(log.find((c) => (c as unknown[])[0] === 'reply.send'), ['reply.send', { runId: f.issueRun().id, text: 'Half up.' }])
  assert.ok(view.find({ type: 'Text', text: 'Reply sent.' }))
  await view.unmount()
  const task = await boot([f.taskNeedsYou()])
  assert.equal(task.find({ type: 'Textarea' }), null)
  assert.ok(task.find({ type: 'Callout', text: /Keep the 0.3.4 section/ }))
  assert.ok(task.find({ type: 'Link', text: 'Open session' }))
  await task.unmount()
})

test('end states: done shows its outcome and Remove; stopped and stuck say why', async () => {
  const done = await boot([f.merged()])
  assert.ok(done.find({ type: 'Badge', text: 'Done' }))
  assert.equal(done.find({ type: 'Collapsible', text: /#1171/ })?.props.description, undefined)
  assert.ok(done.find({ type: 'Link', text: 'PR #1176' }))
  assert.ok(done.find({ type: 'Text', text: 'merged · 12 min ago' }))
  assert.equal(done.find({ type: 'Progress' }), null)
  assert.ok(done.find({ type: 'Button', text: 'Remove from panel' }))
  await done.unmount()
  const stopped = await boot([f.taskStopped()])
  assert.ok(stopped.find({ type: 'Callout', text: /The session ended with 2 steps left\./ }))
  assert.equal(stopped.find({ type: 'Progress' }), null)
  assert.ok(stopped.find({ type: 'Button', text: 'Remove from panel' }))
  await stopped.unmount()
  const stuck = await boot([f.stuck()])
  assert.ok(stuck.find({ type: 'Callout', text: /No activity for 34 min\./ }))
  assert.ok(stuck.find({ type: 'Text', text: 'Now: Fix rounding in cart totals' }))
  assert.equal(stuck.find({ type: 'Button', text: 'Remove from panel' }), null)
  await stuck.unmount()
})

test('loading, no steps, a stale read, and every read failing', async () => {
  const loading = await boot([f.loadingRun()])
  assert.ok(loading.find({ type: 'Skeleton' }))
  assert.ok(loading.find({ type: 'Text', text: 'Loading steps' }))
  await loading.unmount()
  const quiet = await boot([f.noSteps()])
  assert.ok(quiet.find({ type: 'Text', text: 'This session reports no steps.' }))
  assert.equal(quiet.findAll({ type: 'Link', text: 'Open session' }).length, 1)
  await quiet.unmount()
  const log: unknown[] = []
  const stale = await boot([f.staleRead(), f.taskRun()], [], { calls: log, persisted: { 'open-runs': { [f.issueRun().id]: true } } })
  assert.ok(stale.find({ type: 'Text', text: 'Data from 4 min ago' }))
  await stale.press({ type: 'Link', text: 'Try again' })
  assert.deepEqual(log[0], ['epics.refresh', {}])
  await stale.unmount()
  const all = await boot([f.staleRead(), f.taskRun({ readError: { source: 'orca', message: 'x' } })])
  assert.ok(all.find({ type: 'Callout', text: /Couldn't reach GitHub\. Showing data from 4 min ago\./ }))
  assert.equal(all.find({ type: 'Text', text: /^Data from/ }), null)
  await all.unmount()
})

test('a split issue with no epic lists its lanes in the card', async () => {
  const view = await boot([f.splitRun()])
  assert.ok(view.find({ type: 'Text', text: '2 lanes' }))
  assert.ok(view.find({ type: 'Text', text: '#1171 · API change' }))
  assert.ok(view.find({ type: 'Link', text: 'PR #1177' }))
  assert.equal(view.find({ type: 'Link', text: 'PR #1176' }), null)
  await view.unmount()
})

test('several runs: the one that needs you opens, others fold with line 2, failures show on top, and +1 more run expands', async () => {
  const view = await boot([f.taskOther(), f.taskFailed(), { ...f.issueNeedsYou(), id: 'wedgey/storefront#1180', number: 1180 }, f.merged()])
  const cards = view.findAll({ type: 'Collapsible' })
  assert.deepEqual(cards.map((c) => [c.props.title, c.props.open]), [
    ['#1180', true],
    ['Update the README for release 0.3.5', false]
  ])
  assert.equal(cards[1].props.description, '2 of 4 steps')
  assert.ok(view.find({ type: 'Callout', text: /Update the README… failed/ }))
  assert.ok(view.find({ type: 'Badge', text: '1 failed' }))
  assert.equal(view.find({ type: 'Badge', text: /needs you/ }), null, 'its card is open')
  await view.press({ type: 'Link', text: '+2 more runs · Running' })
  assert.equal(view.findAll({ type: 'Collapsible' }).length, 4)
  await view.press({ type: 'Link', text: 'See why' })
  assert.equal(view.find({ type: 'Collapsible', text: /README/ })?.props.open, true)
  await view.unmount()
})

test('beside an epic: the epic head and tabs under the folded runs; a folded run that needs you gets a chip and a Reply callout', async () => {
  const view = await boot([f.taskRun(), f.issueNeedsYou()], [epicA()], { extra: { activity: [...activity(), ...f.runActivity()] }, persisted: { 'open-tickets': { 'wedgey/orca-plugins#1107': true } } })
  assert.ok(view.find({ type: 'Heading', text: 'Activity' }))
  assert.ok(view.find({ type: 'Heading', text: '#1103 Order history: list and detail' }))
  assert.ok(view.find({ type: 'Tabs' }))
  assert.ok(view.find({ type: 'Callout', text: /#1107 needs you/ }))
  assert.ok(view.find({ type: 'Callout', text: /#1171 needs you/ }))
  assert.ok(view.find({ type: 'Badge', text: '1 needs you' }), 'only the folded run: #1107 is open')
  await view.press(view.findAll({ type: 'Link', text: 'Reply' })[1])
  assert.equal(view.find({ type: 'Collapsible', text: /#1171/ })?.props.open, true)
  assert.equal(view.find({ type: 'Badge', text: /needs you/ }), null)
  await view.select({ type: 'Tabs' }, 'activity')
  assert.ok(text(view).includes('Step done: Read the current README'))
  assert.ok(text(view).includes('Split into 2 lanes'))
  assert.ok(view.find({ type: 'Badge', text: '1 needs you' }), 'off the Tickets tab #1107 is off screen')
  await view.unmount()
})

test('the Lanes tab lists a split run under its own group line', async () => {
  const view = await boot([f.splitRun()], [epicA()], { persisted: { tab: 'lanes' } })
  assert.ok(view.find({ type: 'Text', text: '#1171 · 2 lanes' }))
  assert.ok(view.find({ type: 'Collapsible', text: /#1171 · UI change/ }))
  await view.toggle({ type: 'Collapsible', text: /#1171 · API change/ })
  assert.ok(view.find({ type: 'Link', text: 'Open lane session' }))
  await view.unmount()
})

test('a folded card whose read failed says so on line 2', async () => {
  const view = await boot([f.taskRun(), f.staleRead()], [], { persisted: { 'open-runs': { [f.taskRun().id]: true, [f.issueRun().id]: false } } })
  assert.equal(view.find({ type: 'Collapsible', text: /#1171/ })?.props.description, 'Data from 4 min ago')
  await view.unmount()
})

test('a card folded while running opens once it needs you', async () => {
  const view = await boot([f.issueNeedsYou()], [epicA()], { persisted: { 'open-runs': { [f.issueRun().id]: { open: false, state: 'PR open' } } } })
  assert.equal(view.find({ type: 'Collapsible', text: /#1171/ })?.props.open, true)
  await view.toggle({ type: 'Collapsible', text: /#1171/ })
  assert.deepEqual((view.persisted.plugin['open-runs'] as Record<string, unknown>)[f.issueRun().id], { open: false, state: 'Needs you', askedAt: f.issueNeedsYou().question!.askedAt })
  assert.equal(view.find({ type: 'Collapsible', text: /#1171/ })?.props.open, false)
  await view.unmount()
})

test('a failed Remove from panel shows the reason under the button', async () => {
  const view = await mount(panel, {
    host: mockHost({ requests: { 'epics.get': modelOf([f.taskFailed()]), 'run.remove': () => { throw new Error('Storage is full.') } } as never })
  })
  await view.press({ type: 'Button', text: 'Remove from panel' })
  assert.equal(view.find({ type: 'Text', text: /Storage is full\./ })?.props.tone, 'danger')
  await view.unmount()
})
