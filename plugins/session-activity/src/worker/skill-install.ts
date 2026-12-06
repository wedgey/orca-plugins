import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { SKILL_MD } from './contract-copy'

export type SkillHost = { storage: Pick<OrcaWorkerApi['storage'], 'get' | 'set'>; log(message: string): void }

const NAME = 'run-epic'
const HASH_KEY = 'skill.runEpic.sha256'
/** Orca's own global skill folders for agents that do not read ~/.agents/skills (Codex and others read it directly). */
const AGENT_SKILL_DIRS = [
  ['.claude', 'skills'],
  ['.cursor', 'skills'],
  ['.factory', 'skills'],
  ['.continue', 'skills'],
  ['.trae-cn', 'skills'],
  ['.grok', 'skills'],
  ['.augment', 'skills'],
  ['.zcode', 'skills'],
  ['.codebuddy', 'skills'],
  ['.kiro', 'skills'],
  ['.gemini', 'config', 'skills'],
  ['.openclaude', 'skills']
]

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const present = (path: string) => {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

/**
 * Puts the run-epic skill where Orca puts its own skills: the file in ~/.agents/skills, a link in each agent folder that exists.
 * Overwrites only a file this plugin wrote (its hash is in storage), so a person's edits and a same-name skill stay.
 */
export async function syncSkill(host: SkillHost, home: string, text = SKILL_MD): Promise<void> {
  const dir = join(home, '.agents', 'skills', NAME)
  const file = join(dir, 'SKILL.md')
  try {
    const current = existsSync(file) ? readFileSync(file, 'utf8') : null
    if (current !== text) {
      const last = (await host.storage.get(HASH_KEY)) as string | null
      if (current !== null && sha(current) !== last) {
        host.log(`run-epic skill: ${file} differs from the copy this plugin wrote, so it stays as it is`)
        return
      }
      mkdirSync(dir, { recursive: true })
      writeFileSync(file, text)
    }
    await host.storage.set(HASH_KEY, sha(text))
    for (const segments of AGENT_SKILL_DIRS) {
      const link = join(home, ...segments, NAME)
      if (!existsSync(join(home, segments[0])) || present(link)) continue
      mkdirSync(dirname(link), { recursive: true })
      // Windows junctions need an absolute target; elsewhere a relative link matches Orca's own links.
      if (process.platform === 'win32') symlinkSync(dir, link, 'junction')
      else symlinkSync(relative(dirname(link), dir), link, 'dir')
    }
  } catch (e) {
    host.log(`run-epic skill: ${e instanceof Error ? e.message : String(e)}`)
  }
}
