import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { QueuePaths } from './paths.ts'

export const SKILL_NAME = 'command-queue'

export function agentSkillTargets(home: string): string[] {
  return [
    join(home, '.claude', 'skills', SKILL_NAME),
    join(home, '.codex', 'skills', SKILL_NAME),
    join(home, '.gemini', 'config', 'skills', SKILL_NAME),
  ]
}

export function installSkill(paths: QueuePaths, sourceSkillFile: string): { installed: boolean; links: string[] } {
  const content = readFileSync(sourceSkillFile, 'utf8')
  const destFile = join(paths.skillDir, 'SKILL.md')
  mkdirSync(paths.skillDir, { recursive: true })
  if (!existsSync(destFile)) {
    writeFileSync(destFile, content, 'utf8')
  }
  const links: string[] = []
  for (const linkPath of agentSkillTargets(paths.home)) {
    try {
      mkdirSync(dirname(linkPath), { recursive: true })
      if (!existsSync(linkPath)) {
        symlinkSync(paths.skillDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
      }
      links.push(linkPath)
    } catch {
      /* agent folder may not be writable; skip silently */
    }
  }
  return { installed: true, links }
}

export function checkSkill(paths: QueuePaths): { installed: boolean; path: string } {
  const destFile = join(paths.skillDir, 'SKILL.md')
  return { installed: existsSync(destFile), path: destFile }
}

export function removeSkill(paths: QueuePaths): void {
  for (const linkPath of agentSkillTargets(paths.home)) {
    try {
      const stat = lstatSync(linkPath)
      if (stat.isSymbolicLink()) rmSync(linkPath, { force: true })
    } catch {
      /* absent */
    }
  }
  rmSync(paths.skillDir, { recursive: true, force: true })
}
