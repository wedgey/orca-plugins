// Runs the probe through mountWorker: proves Node's execFile, not the desktop worker.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { runJson } from './cli'

test('cli.probe: execFile runs gh and orca and their stdout parses as JSON', async () => {
  const worker = await mountWorker(main, { host: mockHost() })
  const probe = await worker.request('cli.probe', { run: process.env.SPIKE_RUN })
  console.log(JSON.stringify({ node: probe.node, electron: probe.electron, results: probe.results, fallbacks: probe.fallbacks }))
  for (const r of probe.results) assert.equal(r.ok, true, `${r.cmd}: ${r.error}`)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('runJson: a missing binary resolves ok:false with code ENOENT', async () => {
  const r = await runJson('/nonexistent/x', [])
  assert.equal(r.ok, false)
  assert.equal(r.code, 'ENOENT')
})

test('runJson: JSON with ok:false resolves ok:false', async () => {
  const r = await runJson(process.execPath, ['-e', 'console.log(JSON.stringify({ok:false}))'])
  assert.equal(r.ok, false)
  assert.deepEqual(r.topKeys, ['ok'])
})
