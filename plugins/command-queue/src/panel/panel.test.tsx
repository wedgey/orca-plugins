import { assert, mockHost, mount, test } from 'orca/testing'
import type { PanelStatePayload } from '../protocol.ts'
import * as panel from './panel.tsx'
import check from './panel.check.ts'

const scenarios = check as unknown as Record<string, { requests: { 'state.get': PanelStatePayload } }>

async function boot(name = 'queue', persisted?: Record<string, unknown>, edit?: (state: PanelStatePayload) => void) {
  const state = structuredClone(scenarios[name]!.requests['state.get'])
  edit?.(state)
  const calls: [string, unknown][] = []
  const action = (method: string) => (input: unknown) => (calls.push([method, input]), { ok: true, state })
  const methods = ['queue.stop', 'queue.move', 'queue.cancel', 'priority.set']
  const view = await mount(panel, {
    host: mockHost({
      requests: { 'state.get': persisted ? { ...state, focusTab: null } : state, ...Object.fromEntries(methods.map((m) => [m, action(m)])) },
    }),
    persisted: persisted ? { plugin: persisted } : undefined,
  })
  assert.deepEqual(view.errors, [])
  return { view, calls, state }
}

test('a press on a row opens its details, and a second press closes them', async () => {
  const { view } = await boot()
  assert.equal(view.find({ type: 'KeyValue' }), null)
  await view.press({ type: 'ListItem', label: 'refund-rounding' })
  const items = view.find({ type: 'KeyValue' })!.props.items as { label: string; value: string }[]
  const by = Object.fromEntries(items.map((i) => [i.label, i.value]))
  assert.equal(by.Progress, '1180 of 1530, 2 failed')
  assert.equal(by.Host, 'build-box')
  assert.equal(by.Uses, '2.2 of 32 cores, 1.3 of 128 GB')
  await view.press({ type: 'ListItem', label: 'refund-rounding' })
  assert.equal(view.find({ type: 'KeyValue' }), null)
})

test('stop and remove ask first, and then act on the right task', async () => {
  const { view, calls } = await boot()
  await view.press({ label: 'Stop upgrade-react' })
  assert.deepEqual(calls, [])
  await view.press({ type: 'Button', text: 'Stop' })
  assert.equal(calls[0]![0], 'queue.stop')
  assert.equal((calls[0]![1] as { slot: number }).slot, 2)

  await view.press({ label: 'Remove bulk-export from the queue' })
  await view.press({ type: 'Button', text: 'Cancel' })
  assert.equal(calls.length, 1)
  await view.press({ label: 'Remove bulk-export from the queue' })
  await view.press({ type: 'Button', text: 'Remove' })
  assert.deepEqual(calls[1], ['queue.cancel', { ticket: 'tests-2-local', source: 'broker' }])
})

test('shows only the arrows that can move a task', async () => {
  const { view, calls } = await boot()
  assert.equal(view.findAll({ type: 'Button', text: '↑' }).length, 1)
  assert.equal(view.findAll({ type: 'Button', text: '↓' }).length, 1)
  await view.press({ type: 'Button', text: '↑' })
  assert.deepEqual(calls, [['queue.move', { ticket: 'tests-2-local', where: 'up', source: 'broker' }]])
})

test('hides an arrow when the file queue would refuse the move', async () => {
  const arrows = async (edit: (tests: PanelStatePayload['status']['queues'][number]['waiters']) => void) => {
    const { view } = await boot('queue', undefined, (s) => edit(s.status.queues.find((q) => q.waiters.length === 2)!.waiters))
    return view.findAll({ type: 'Button', text: /^[↑↓]$/ }).length
  }
  assert.equal(await arrows((w) => w.forEach((t) => (t.source = 'local-file'))), 2)
  assert.equal(await arrows((w) => { w.forEach((t) => (t.source = 'local-file')); w[0]!.priority = 'gate' }), 0)
  assert.equal(await arrows((w) => (w[1]!.source = 'local-file')), 0)
  assert.equal(await arrows((w) => (w[0]!.priority = 'gate')), 2)
})

test('shows use against capacity for the fullest host, and the other hosts on request', async () => {
  const { view } = await boot()
  for (const text of ['5 of 5', '7.4 of 12', '23 of 32', '3 of 8', 'dev-laptop, fullest of 3']) assert.ok(view.find({ type: 'Text', text }), text)
  assert.equal(view.find({ type: 'Text', text: '87 of 128' }), null)
  await view.press({ type: 'Button', text: 'All hosts' })
  assert.ok(view.find({ type: 'Text', text: '87 of 128' }))
  // The devpod has no swap, so only two hosts show it.
  assert.equal(view.findAll({ type: 'Text', text: 'Swap' }).length, 2)
})

test('finds a workspace, gives it priority and takes priority away', async () => {
  const { view, calls } = await boot('priority')
  assert.ok(view.find({ type: 'Text', text: 'Not in Orca now' }))
  assert.ok(view.find({ type: 'Text', text: 'shop-web · 2 runs active' }))
  await view.press({ label: 'Remove priority from webhooks-v2' })
  await view.type({ label: 'Find a workspace' }, 'invoice')
  await view.press({ type: 'Button', text: 'Prioritize' })
  assert.deepEqual(calls, [
    ['priority.set', { workspaceId: 'ws-webhooks-v2', prioritized: false }],
    ['priority.set', { workspaceId: 'ws-invoice-pdf', prioritized: true }],
  ])
})

test('opens Settings for a saved Lanes tab, with the lanes closed inside it', async () => {
  const { view } = await boot('settings', { queue: 'lanes' })
  assert.equal(view.find({ type: 'Tabs' })!.props.value, 'settings')
  assert.equal(view.find({ type: 'Collapsible', label: 'Lanes' })!.props.description, 'tests 3 slots, e2e 1, docker-build 1')
})
