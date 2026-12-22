import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../panel'
import { work, workModel } from '../scenarios/work'

const url = 'https://example.atlassian.net/browse/SHOP-41'
const model = workModel([work({ issue: { label: 'SHOP-41', title: null, url } })])
const boot = (open: (i: unknown) => unknown) => mount(panel, { host: mockHost({ requests: { 'epics.get': model, 'link.open': open } as never }) })

test("a link opens in Orca's browser and never carries an href, which the system browser would take", async () => {
  const calls: unknown[] = []
  const view = await boot((i) => (calls.push(i), { opened: true }))
  assert.equal(view.find({ type: 'Link', text: 'SHOP-41' })?.props.href, undefined)
  await view.press({ type: 'Link', text: 'SHOP-41' })
  assert.deepEqual(calls, [{ url }])
  assert.equal(view.find({ type: 'Link', text: 'SHOP-41' })?.props.href, undefined)
  await view.unmount()
})

test('a link Orca did not open becomes a plain link and says so', async () => {
  for (const open of [() => ({ opened: false, reason: 'no desktop' }), () => { throw new Error('boom') }]) {
    const view = await boot(open)
    await view.press({ type: 'Link', text: 'SHOP-41' })
    assert.equal(view.find({ type: 'Link', text: 'SHOP-41' })?.props.href, url)
    assert.ok(view.find({ type: 'Text', text: /^Orca couldn't open it \((no desktop|boom)\)\. Press again for your browser\.$/ }))
    await view.unmount()
  }
})

test('presses while a link is on its way open one tab', async () => {
  let calls = 0
  let done = (_: unknown) => {}
  const view = await boot(() => (calls++, new Promise((r) => (done = r))))
  void view.press({ type: 'Link', text: 'SHOP-41' })
  void view.press({ type: 'Link', text: 'SHOP-41' })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(calls, 1)
  done({ opened: true })
  await new Promise((r) => setTimeout(r, 20))
  await view.unmount()
})
