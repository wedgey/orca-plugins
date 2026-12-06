import { assert, mountWorker, test } from 'orca/testing'
import * as worker from './worker'

test('the worker activates', async () => {
  const w = await mountWorker(worker)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})
