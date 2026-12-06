import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert, mountWorker, test } from 'orca/testing'
import * as worker from './worker'
import { withTempHome } from './worker/temp-home'

const skillIn = (home: string) => join(home, '.agents', 'skills', 'run-epic', 'SKILL.md')
const settle = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setTimeout(r, 10))
}

test('the worker activates and installs the run-epic skill', () =>
  withTempHome(async (home) => {
    mkdirSync(join(home, '.claude'))
    const w = await mountWorker(worker)
    await settle(() => existsSync(skillIn(home)))
    assert.ok(existsSync(skillIn(home)))
    await settle(() => existsSync(join(home, '.claude', 'skills', 'run-epic')))
    assert.ok(existsSync(join(home, '.claude', 'skills', 'run-epic', 'SKILL.md')))
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(w.refusals, [])
    await w.deactivate()
    assert.equal(existsSync(skillIn(home)), false)
    assert.equal(existsSync(join(home, '.claude', 'skills', 'run-epic')), false)
  }))

test('a worker stopped at once removes the skill it was still installing', () =>
  withTempHome(async (home) => {
    mkdirSync(join(home, '.claude'))
    const w = await mountWorker(worker)
    await w.deactivate()
    assert.equal(existsSync(skillIn(home)), false)
    assert.equal(existsSync(join(home, '.claude', 'skills', 'run-epic')), false)
  }))

test('under orca plugin check the worker installs nothing', () =>
  withTempHome(
    async (home) => {
      const w = await mountWorker(worker)
      await settle(() => false)
      assert.equal(existsSync(skillIn(home)), false)
      await w.deactivate()
    },
    { ORCA_PLUGIN_CHECK_PANELS: '{}' }
  ))
