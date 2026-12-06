import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { SKILL_MD } from './contract-copy'

export type SkillHost = { storage: Pick<OrcaWorkerApi['storage'], 'get' | 'set'>; log(message: string): void }

const NAME = 'run-epic'
const HASH_KEY = 'skill.runEpic.sha256'
/** Orca's global skill folders for agents that do not read ~/.agents/skills, with the variable that moves each agent's home. */
const AGENT_SKILL_DIRS: { segments: string[]; homeEnv?: string }[] = [
  { segments: ['.claude', 'skills'], homeEnv: 'CLAUDE_CONFIG_DIR' },
  { segments: ['.cursor', 'skills'] },
  { segments: ['.factory', 'skills'] },
  { segments: ['.continue', 'skills'] },
  { segments: ['.trae-cn', 'skills'] },
  { segments: ['.grok', 'skills'], homeEnv: 'GROK_HOME' },
  { segments: ['.augment', 'skills'] },
  { segments: ['.zcode', 'skills'] },
  { segments: ['.codebuddy', 'skills'] },
  { segments: ['.kiro', 'skills'], homeEnv: 'KIRO_HOME' },
  { segments: ['.gemini', 'config', 'skills'] },
  { segments: ['.openclaude', 'skills'], homeEnv: 'OPENCLAUDE_CONFIG_DIR' }
]

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const present = (path: string) => {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}
const skillsRoot = (home: string, { segments, homeEnv }: (typeof AGENT_SKILL_DIRS)[number], env: NodeJS.ProcessEnv) => {
  const moved = homeEnv && env[homeEnv]?.trim()
  return moved && isAbsolute(moved) ? join(moved, 'skills') : join(home, ...segments)
}

/**
 * Puts the run-epic skill where Orca puts its own skills: the file in ~/.agents/skills, a link in each agent folder that exists.
 * Overwrites only a file this plugin wrote (its hash is in storage), so a person's edits and a same-name skill stay.
 */
export async function syncSkill(host: SkillHost, home?: string, text = SKILL_MD, env = process.env): Promise<void> {
  let dir: string
  let roots: string[]
  try {
    home ??= homedir()
    // Read every path before the first await: a test restores the agent home variables when it ends.
    roots = AGENT_SKILL_DIRS.map((agent) => skillsRoot(home as string, agent, env))
    dir = join(home, '.agents', 'skills', NAME)
    const file = join(dir, 'SKILL.md')
    const current = existsSync(file) ? readFileSync(file, 'utf8') : null
    if (current !== text) {
      // A stored hash means this plugin owns the folder, even when the person added a file and remove kept it.
      const stored = await host.storage.get(HASH_KEY)
      const foreign = current === null ? stored == null && existsSync(dir) && readdirSync(dir).some((f) => f !== 'SKILL.md.tmp' && !f.startsWith('.')) : sha(current) !== stored
      if (foreign) {
        host.log(`run-epic skill: ${dir} is not the copy this plugin wrote, so it stays as it is`)
        return
      }
      mkdirSync(dir, { recursive: true })
      writeFileSync(`${file}.tmp`, text)
      renameSync(`${file}.tmp`, file)
    }
    await host.storage.set(HASH_KEY, sha(text))
  } catch (e) {
    host.log(`run-epic skill: ${message(e)}`)
    return
  }
  for (const root of roots) {
    const link = join(root, NAME)
    try {
      if (!existsSync(dirname(root)) || present(link)) continue
      mkdirSync(root, { recursive: true })
      // Windows junctions need an absolute target. Elsewhere the link is relative between real paths, as Orca's are,
      // so it still resolves when ~/.claude or ~/.agents is itself a link.
      if (process.platform === 'win32') symlinkSync(dir, link, 'junction')
      else symlinkSync(relative(realpathSync(root), realpathSync(dir)), link, 'dir')
    } catch (e) {
      host.log(`run-epic skill: ${link}: ${message(e)}`)
    }
  }
}

/**
 * Takes away what syncSkill wrote, when Orca stops the worker. Keeps a file the person edited, its links,
 * and any other file in the folder. Synchronous, because Orca gives deactivate only a short grace time.
 */
export function removeSkill(host: Pick<SkillHost, 'log'>, home?: string, text = SKILL_MD, env = process.env): void {
  try {
    home ??= homedir()
    const dir = join(home, '.agents', 'skills', NAME)
    const file = join(dir, 'SKILL.md')
    if (!existsSync(file) || readFileSync(file, 'utf8') !== text) return
    const real = realpathSync(dir)
    for (const agent of AGENT_SKILL_DIRS) {
      const link = join(skillsRoot(home, agent, env), NAME)
      try {
        if (lstatSync(link).isSymbolicLink() && realpathSync(link) === real) unlinkSync(link)
      } catch {
        // No link here, or one that no longer resolves: nothing of ours to take away.
      }
    }
    unlinkSync(file)
    if (readdirSync(dir).length === 0) rmdirSync(dir)
  } catch (e) {
    host.log(`run-epic skill: ${message(e)}`)
  }
}
