import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { SKILL_MD } from './contract-copy'
import { syncSkill, type SkillHost } from './skill-install'

const fakeHost = () => {
  const store = new Map<string, unknown>()
  const logs: string[] = []
  const host: SkillHost = {
    storage: { get: async (k) => (store.get(k) ?? null) as never, set: async (k, v) => void store.set(k, v) },
    log: (m) => void logs.push(m)
  }
  return { host, logs }
}
const newHome = (...agentDirs: string[]) => {
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  for (const d of agentDirs) mkdirSync(join(home, d), { recursive: true })
  return home
}
const skillFile = (home: string) => join(home, '.agents', 'skills', 'run-epic', 'SKILL.md')

test('writes the skill to the shared folder and links it into agent folders that exist', async () => {
  const home = newHome('.claude', '.gemini')
  const { host, logs } = fakeHost()
  await syncSkill(host, home)
  assert.equal(readFileSync(skillFile(home), 'utf8'), SKILL_MD)
  const claude = join(home, '.claude', 'skills', 'run-epic')
  assert.ok(lstatSync(claude).isSymbolicLink())
  assert.equal(readlinkSync(claude), join('..', '..', '.agents', 'skills', 'run-epic'))
  assert.equal(readFileSync(join(claude, 'SKILL.md'), 'utf8'), SKILL_MD)
  assert.equal(readFileSync(join(home, '.gemini', 'config', 'skills', 'run-epic', 'SKILL.md'), 'utf8'), SKILL_MD)
  assert.equal(existsSync(join(home, '.cursor')), false)
  assert.deepEqual(logs, [])
})

test('replaces the copy it wrote when the plugin text changes', async () => {
  const home = newHome('.claude')
  const { host } = fakeHost()
  mkdirSync(join(home, '.agents', 'skills', 'run-epic'), { recursive: true })
  writeFileSync(skillFile(home), 'old text')
  await syncSkill(host, home, 'old text')
  await syncSkill(host, home)
  assert.equal(readFileSync(skillFile(home), 'utf8'), SKILL_MD)
})

test('keeps a copy the person edited', async () => {
  const home = newHome()
  const { host, logs } = fakeHost()
  await syncSkill(host, home)
  writeFileSync(skillFile(home), 'my edits')
  await syncSkill(host, home, 'a newer plugin text')
  assert.equal(readFileSync(skillFile(home), 'utf8'), 'my edits')
  assert.equal(logs.length, 1)
})

test('keeps a skill of the same name that the plugin did not write', async () => {
  const home = newHome('.claude')
  const { host } = fakeHost()
  mkdirSync(join(home, '.agents', 'skills', 'run-epic'), { recursive: true })
  writeFileSync(skillFile(home), 'someone else')
  const own = join(home, '.claude', 'skills', 'run-epic')
  mkdirSync(own, { recursive: true })
  await syncSkill(host, home)
  assert.equal(readFileSync(skillFile(home), 'utf8'), 'someone else')
  assert.equal(lstatSync(own).isSymbolicLink(), false)
})

test('logs a write error and does not throw', async () => {
  const home = newHome()
  writeFileSync(join(home, '.agents'), 'a file, not a folder')
  const { host, logs } = fakeHost()
  await syncSkill(host, home)
  assert.equal(logs.length, 1)
})
