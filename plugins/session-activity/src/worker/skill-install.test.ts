import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { SKILL_MD } from './contract-copy'
import { removeSkill, syncSkill, type SkillHost } from './skill-install'
import { tempHome } from './temp-home'

const fakeHost = (failing = false) => {
  const store = new Map<string, unknown>()
  const logs: string[] = []
  const fail = async () => {
    throw new Error('storage down')
  }
  const host: SkillHost = {
    storage: failing ? { get: fail, set: fail } : { get: async (k) => (store.get(k) ?? null) as never, set: async (k, v) => void store.set(k, v) },
    log: (m) => void logs.push(m)
  }
  return { host, logs }
}
const newHome = (...agentDirs: string[]) => {
  const home = tempHome()
  for (const d of agentDirs) mkdirSync(join(home, d), { recursive: true })
  return home
}
const skillDir = (home: string) => join(home, '.agents', 'skills', 'run-epic')
const skillFile = (home: string) => join(skillDir(home), 'SKILL.md')
const noEnv = {}
const present = (path: string) => {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

test('writes the skill to the shared folder and links it into agent folders that exist', async () => {
  const home = newHome('.claude', '.gemini/config')
  const { host, logs } = fakeHost()
  await syncSkill(host, home, SKILL_MD, noEnv)
  assert.equal(readFileSync(skillFile(home), 'utf8'), SKILL_MD)
  const claude = join(home, '.claude', 'skills', 'run-epic')
  assert.ok(lstatSync(claude).isSymbolicLink())
  assert.equal(readlinkSync(claude), join('..', '..', '.agents', 'skills', 'run-epic'))
  assert.equal(readFileSync(join(claude, 'SKILL.md'), 'utf8'), SKILL_MD)
  assert.equal(readFileSync(join(home, '.gemini', 'config', 'skills', 'run-epic', 'SKILL.md'), 'utf8'), SKILL_MD)
  assert.equal(existsSync(join(home, '.cursor')), false)
  assert.deepEqual(logs, [])
})

test('links into the folder CLAUDE_CONFIG_DIR names', async () => {
  const home = newHome()
  const config = join(home, 'elsewhere', 'claude')
  mkdirSync(config, { recursive: true })
  await syncSkill(fakeHost().host, home, SKILL_MD, { CLAUDE_CONFIG_DIR: config })
  assert.equal(readFileSync(join(config, 'skills', 'run-epic', 'SKILL.md'), 'utf8'), SKILL_MD)
})

test('a link still resolves when the agent folder is itself a link', async () => {
  const home = newHome('dotfiles/claude')
  symlinkSync(join('dotfiles', 'claude'), join(home, '.claude'))
  await syncSkill(fakeHost().host, home, SKILL_MD, noEnv)
  assert.equal(readFileSync(join(home, '.claude', 'skills', 'run-epic', 'SKILL.md'), 'utf8'), SKILL_MD)
})

test('one agent folder that fails does not stop the others', async () => {
  const home = newHome('.claude', '.cursor', '.kiro')
  writeFileSync(join(home, '.cursor', 'skills'), 'a file, not a folder')
  const { host, logs } = fakeHost()
  await syncSkill(host, home, SKILL_MD, noEnv)
  assert.ok(existsSync(join(home, '.claude', 'skills', 'run-epic', 'SKILL.md')))
  assert.ok(existsSync(join(home, '.kiro', 'skills', 'run-epic', 'SKILL.md')))
  assert.equal(logs.length, 1)
})

test('keeps a link or folder already in an agent folder', async () => {
  const home = newHome('.claude/skills')
  const link = join(home, '.claude', 'skills', 'run-epic')
  symlinkSync('nowhere', link)
  await syncSkill(fakeHost().host, home, SKILL_MD, noEnv)
  assert.equal(readlinkSync(link), 'nowhere')
})

test('replaces the copy it wrote when the plugin text changes', async () => {
  const home = newHome('.claude')
  const { host } = fakeHost()
  await syncSkill(host, home, 'old text', noEnv)
  await syncSkill(host, home, SKILL_MD, noEnv)
  assert.equal(readFileSync(skillFile(home), 'utf8'), SKILL_MD)
})

test('keeps a copy the person edited', async () => {
  const home = newHome()
  const { host, logs } = fakeHost()
  await syncSkill(host, home, SKILL_MD, noEnv)
  writeFileSync(skillFile(home), 'my edits')
  await syncSkill(host, home, 'a newer plugin text', noEnv)
  assert.equal(readFileSync(skillFile(home), 'utf8'), 'my edits')
  assert.equal(logs.length, 1)
})

test('keeps a skill of the same name that the plugin did not write', async () => {
  const home = newHome('.claude')
  mkdirSync(skillDir(home), { recursive: true })
  writeFileSync(skillFile(home), 'someone else')
  const own = join(home, '.claude', 'skills', 'run-epic')
  mkdirSync(own, { recursive: true })
  await syncSkill(fakeHost().host, home, SKILL_MD, noEnv)
  assert.equal(readFileSync(skillFile(home), 'utf8'), 'someone else')
  assert.equal(lstatSync(own).isSymbolicLink(), false)
})

test('keeps a same-name folder that has no SKILL.md', async () => {
  const home = newHome()
  mkdirSync(skillDir(home), { recursive: true })
  writeFileSync(join(skillDir(home), 'notes.md'), 'other tool')
  const { host, logs } = fakeHost()
  await syncSkill(host, home, SKILL_MD, noEnv)
  assert.equal(existsSync(skillFile(home)), false)
  assert.equal(logs.length, 1)
})

test('a write error or a storage error is logged, not thrown', async () => {
  const home = newHome()
  writeFileSync(join(home, '.agents'), 'a file, not a folder')
  const first = fakeHost()
  await syncSkill(first.host, home, SKILL_MD, noEnv)
  assert.equal(first.logs.length, 1)
  const second = fakeHost(true)
  await syncSkill(second.host, newHome(), SKILL_MD, noEnv)
  assert.equal(second.logs.length, 1)
})

test('a temp file left by a broken first install does not block the install', async () => {
  const home = newHome()
  mkdirSync(skillDir(home), { recursive: true })
  writeFileSync(`${skillFile(home)}.tmp`, 'half')
  await syncSkill(fakeHost().host, home, SKILL_MD, noEnv)
  assert.equal(readFileSync(skillFile(home), 'utf8'), SKILL_MD)
})

test('remove takes away the skill and its agent links', async () => {
  const home = newHome('.claude', '.cursor')
  await syncSkill(fakeHost().host, home, SKILL_MD, noEnv)
  const { host, logs } = fakeHost()
  removeSkill(host, home, SKILL_MD, noEnv)
  assert.equal(existsSync(skillDir(home)), false)
  assert.equal(present(join(home, '.claude', 'skills', 'run-epic')), false)
  assert.equal(present(join(home, '.cursor', 'skills', 'run-epic')), false)
  assert.ok(existsSync(join(home, '.claude', 'skills')))
  assert.deepEqual(logs, [])
})

test('remove keeps a skill file the person edited, and its links', async () => {
  const home = newHome('.claude')
  await syncSkill(fakeHost().host, home, SKILL_MD, noEnv)
  writeFileSync(skillFile(home), 'my edits')
  removeSkill(fakeHost().host, home, SKILL_MD, noEnv)
  assert.equal(readFileSync(skillFile(home), 'utf8'), 'my edits')
  assert.equal(readFileSync(join(home, '.claude', 'skills', 'run-epic', 'SKILL.md'), 'utf8'), 'my edits')
})

test('remove keeps a same-name agent skill that is not a link to this skill', async () => {
  const home = newHome('.claude/skills/run-epic')
  writeFileSync(join(home, '.claude', 'skills', 'run-epic', 'SKILL.md'), 'theirs')
  await syncSkill(fakeHost().host, home, SKILL_MD, noEnv)
  removeSkill(fakeHost().host, home, SKILL_MD, noEnv)
  assert.equal(readFileSync(join(home, '.claude', 'skills', 'run-epic', 'SKILL.md'), 'utf8'), 'theirs')
  assert.equal(existsSync(skillDir(home)), false)
})

test('remove keeps other files in the skill folder', async () => {
  const home = newHome()
  await syncSkill(fakeHost().host, home, SKILL_MD, noEnv)
  writeFileSync(join(skillDir(home), 'notes.md'), 'mine')
  removeSkill(fakeHost().host, home, SKILL_MD, noEnv)
  assert.equal(existsSync(skillFile(home)), false)
  assert.equal(readFileSync(join(skillDir(home), 'notes.md'), 'utf8'), 'mine')
})

test('after remove kept another file, the next start installs the skill again', async () => {
  const home = newHome('.claude')
  const { host, logs } = fakeHost()
  await syncSkill(host, home, SKILL_MD, noEnv)
  writeFileSync(join(skillDir(home), '.DS_Store'), '')
  removeSkill(host, home, SKILL_MD, noEnv)
  await syncSkill(host, home, SKILL_MD, noEnv)
  assert.equal(readFileSync(skillFile(home), 'utf8'), SKILL_MD)
  assert.equal(readFileSync(join(home, '.claude', 'skills', 'run-epic', 'SKILL.md'), 'utf8'), SKILL_MD)
  assert.deepEqual(logs, [])
})

test('remove keeps an agent link named run-epic that points at another skill', async () => {
  const home = newHome('.claude/skills', 'elsewhere')
  writeFileSync(join(home, 'elsewhere', 'SKILL.md'), 'theirs')
  symlinkSync(join(home, 'elsewhere'), join(home, '.claude', 'skills', 'run-epic'), 'dir')
  await syncSkill(fakeHost().host, home, SKILL_MD, noEnv)
  removeSkill(fakeHost().host, home, SKILL_MD, noEnv)
  assert.equal(readFileSync(join(home, '.claude', 'skills', 'run-epic', 'SKILL.md'), 'utf8'), 'theirs')
  assert.equal(existsSync(skillDir(home)), false)
})

test('a folder that holds only dotfiles and no stored hash still gets the skill', async () => {
  const home = newHome()
  mkdirSync(skillDir(home), { recursive: true })
  writeFileSync(join(skillDir(home), '.DS_Store'), '')
  const { host, logs } = fakeHost()
  await syncSkill(host, home, SKILL_MD, noEnv)
  assert.equal(readFileSync(skillFile(home), 'utf8'), SKILL_MD)
  assert.deepEqual(logs, [])
})

test('remove with nothing installed does nothing', () => {
  const { host, logs } = fakeHost()
  removeSkill(host, newHome('.claude'), SKILL_MD, noEnv)
  assert.deepEqual(logs, [])
})
