import { assert, mount, test } from 'orca/testing'
import * as panel from './panel'

test('the empty panel draws without errors', async () => {
  const view = await mount(panel)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
