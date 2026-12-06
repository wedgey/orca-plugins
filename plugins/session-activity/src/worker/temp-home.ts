import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'session-activity-homes-'))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))

export const tempHome = () => mkdtempSync(join(root, 'home-'))

/** Runs `body` with HOME (and USERPROFILE, which win32 reads) on a temp folder. Restores key by key: replacing process.env cuts it off from homedir(). */
export async function withEnv<T>(vars: Record<string, string>, body: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try {
    return await body()
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}
export const withTempHome = <T>(body: (home: string) => Promise<T>, vars: Record<string, string> = {}) => {
  const home = tempHome()
  // The agent home variables would point the links back at the real folders (Claude Code sets CLAUDE_CONFIG_DIR).
  const agentHomes = { CLAUDE_CONFIG_DIR: '', GROK_HOME: '', KIRO_HOME: '', OPENCLAUDE_CONFIG_DIR: '' }
  return withEnv({ HOME: home, USERPROFILE: home, ...agentHomes, ...vars }, () => body(home))
}
