import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as worker from './worker'
import { withTempHome } from './worker/temp-home'

const skillIn = (home: string) => join(home, '.agents', 'skills', 'run-epic', 'SKILL.md')
const linkIn = (home: string) => join(home, '.claude', 'skills', 'run-epic')
const present = (path: string) => {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}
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
    assert.equal(present(skillIn(home)), false)
    assert.equal(present(linkIn(home)), false)
  }))

test('a worker stopped at once waits for the install, then removes the skill', () =>
  withTempHome(async (home) => {
    mkdirSync(join(home, '.claude'))
    mkdirSync(join(home, '.agents', 'skills', 'run-epic'), { recursive: true })
    writeFileSync(skillIn(home), 'old')
    const oldHash = createHash('sha256').update('old').digest('hex')
    const w = await mountWorker(worker, { host: mockHost({ storage: { 'skill.runEpic.sha256': oldHash } }) })
    await w.deactivate()
    assert.equal(present(skillIn(home)), false)
    assert.equal(present(linkIn(home)), false)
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
