import { writeFileSync } from 'node:fs'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Model } from '../model/types'
import * as worker from '../worker'
import { withEnv } from './temp-home'

// Live, read-only: `LIVE_EPIC=wedgey/orca-plugins#11 [LIVE_DUMP=<file>] orca plugin test .` reads the epic with the real gh and orca CLIs.
test('live: the worker reads LIVE_EPIC through the real CLIs', async () => {
  const id = process.env.LIVE_EPIC?.toLowerCase()
  if (!id) return
  // gh needs the real HOME, so the skill install is skipped instead of moved.
  await withEnv({ ORCA_PLUGIN_CHECK_PANELS: '{}' }, async () => {
    const epics = { [id]: { startedAt: new Date().toISOString(), startedBy: 'prompt' } }
    const w = await mountWorker(worker, { host: mockHost({ storage: { epics } }) })
    const model = (await w.request('epics.get', {})) as Model
    if (process.env.LIVE_DUMP) writeFileSync(process.env.LIVE_DUMP, JSON.stringify(model, null, 2) + '\n')
    const epic = model.epics.find((e) => e.id === id)
    assert.equal(epic?.readError, null)
    assert.ok(epic.tickets.length > 0)
    assert.deepEqual(w.refusals, [])
    await w.deactivate()
  })
})
