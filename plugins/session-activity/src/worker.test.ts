import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mountWorker, test } from 'orca/testing'
import * as worker from './worker'

const withHome = async (env: Record<string, string>, body: (skill: string) => Promise<void>) => {
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  const saved = { ...process.env }
  Object.assign(process.env, { HOME: home, ...env })
  try {
    await body(join(home, '.agents', 'skills', 'run-epic', 'SKILL.md'))
  } finally {
    process.env = saved
  }
}
const settle = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setTimeout(r, 10))
}

test('the worker activates and installs the run-epic skill', () =>
  withHome({}, async (skill) => {
    const w = await mountWorker(worker)
    assert.deepEqual(w.refusals, [])
    await settle(() => existsSync(skill))
    assert.ok(existsSync(skill))
    await w.deactivate()
  }))

test('under orca plugin check the worker installs nothing', () =>
  withHome({ ORCA_PLUGIN_CHECK_PANELS: '{}' }, async (skill) => {
    const w = await mountWorker(worker)
    await settle(() => false)
    assert.equal(existsSync(skill), false)
    await w.deactivate()
  }))
