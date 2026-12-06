/**
 * Opt-in PreToolUse hook installer/uninstaller for Claude Code and Codex.
 *
 * - Never writes without an explicit user action.
 * - Backs up original config files to `~/.agents/command-queue/backup/` before first edit.
 * - Preserves all other hooks and symlinks when installing or removing.
 */

import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { validateSafePath } from './launcher.ts'
import type { QueuePaths } from './paths.ts'

export type HookAgent = 'claude' | 'codex' | 'antigravity'

export const ALL_HOOK_AGENTS: readonly HookAgent[] = ['claude', 'codex', 'antigravity']

export const ANTIGRAVITY_HOOK_KEY = 'command-queue'

export type HookStatus = {
  agent: HookAgent
  file: string
  installed: boolean
  outdated: boolean
  error?: string
}

type HookCommandEntry = { type?: string; command?: string; timeout?: number }
type HookGroup = { matcher?: string; hooks?: HookCommandEntry[] }

function isOurHookCommand(cmd: unknown, agent: HookAgent): boolean {
  if (typeof cmd !== 'string') return false
  return new RegExp(`command-queue(?:\\.cmd)?["']?\\s+hook\\s+${agent}\\b`).test(cmd)
}

function expectedCommand(launcher: string, agent: HookAgent, platform: string): string {
  const prefix = agent === 'codex' && platform === 'win32' ? '& ' : ''
  return `${prefix}"${launcher}" hook ${agent}`
}

export function hookConfigFile(home: string, agent: HookAgent): string {
  if (agent === 'claude') return join(home, '.claude', 'settings.json')
  if (agent === 'codex') return join(home, '.codex', 'hooks.json')
  return join(home, '.gemini', 'config', 'hooks.json')
}

function readTargetJson(file: string): { root: Record<string, unknown>; targetPath: string } {
  const targetPath = existsSync(file) && lstatSync(file).isSymbolicLink() ? realpathSync(file) : file
  if (!existsSync(targetPath)) return { root: {}, targetPath }
  const text = readFileSync(targetPath, 'utf8').trim()
  if (!text) return { root: {}, targetPath }
  const parsed = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${file} is not a JSON object`)
  }
  return { root: parsed as Record<string, unknown>, targetPath }
}

function backupOnce(paths: QueuePaths, file: string, agent: HookAgent): void {
  if (!existsSync(file)) return
  mkdirSync(paths.backup, { recursive: true })
  const dest = join(paths.backup, `${agent}-${Date.now()}.json`)
  const existing = join(paths.backup, `${agent}-original.json`)
  if (!existsSync(existing)) copyFileSync(file, existing)
  else copyFileSync(file, dest)
}

export function inspectHook(
  home: string,
  agent: HookAgent,
  launcher: string,
  platform: string = process.platform,
): HookStatus {
  const file = hookConfigFile(home, agent)
  if (!existsSync(file)) return { agent, file, installed: false, outdated: false }
  try {
    const { root } = readTargetJson(file)
    const want = expectedCommand(launcher, agent, platform)
    let groups: HookGroup[] = []
    if (agent === 'antigravity') {
      const entry = root[ANTIGRAVITY_HOOK_KEY]
      const entryObj = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null
      groups = entryObj && Array.isArray(entryObj.PreToolUse) ? (entryObj.PreToolUse as HookGroup[]) : []
    } else {
      const hooksObj = (root.hooks && typeof root.hooks === 'object' ? root.hooks : {}) as Record<string, unknown>
      groups = Array.isArray(hooksObj.PreToolUse) ? (hooksObj.PreToolUse as HookGroup[]) : []
    }
    let foundAny = false
    let foundExact = false
    for (const g of groups) {
      for (const h of g.hooks ?? []) {
        if (isOurHookCommand(h.command, agent)) {
          foundAny = true
          if (h.command === want) foundExact = true
        }
      }
    }
    return { agent, file, installed: foundAny, outdated: foundAny && !foundExact }
  } catch (err) {
    return { agent, file, installed: false, outdated: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function installHook(
  paths: QueuePaths,
  agent: HookAgent,
  launcher: string,
  platform: string = process.platform,
): HookStatus {
  validateSafePath(launcher)
  const file = hookConfigFile(paths.home, agent)
  const { root, targetPath } = readTargetJson(file)
  backupOnce(paths, targetPath, agent)

  const cmd = expectedCommand(launcher, agent, platform)
  if (agent === 'antigravity') {
    const updated: Record<string, unknown> = {
      ...root,
      [ANTIGRAVITY_HOOK_KEY]: {
        PreToolUse: [
          {
            matcher: 'run_command',
            hooks: [{ type: 'command', command: cmd, timeout: 10 }],
          },
        ],
      },
    }
    mkdirSync(dirname(targetPath), { recursive: true })
    writeFileSync(targetPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
    return { agent, file, installed: true, outdated: false }
  }

  const hooksObj =
    root.hooks && typeof root.hooks === 'object' && !Array.isArray(root.hooks)
      ? ({ ...(root.hooks as Record<string, unknown>) } as Record<string, unknown>)
      : {}
  const existingGroups = Array.isArray(hooksObj.PreToolUse) ? (hooksObj.PreToolUse as HookGroup[]) : []

  // Remove any previous version of our hook while preserving every other hook entry
  const cleaned: HookGroup[] = []
  for (const g of existingGroups) {
    const kept = (g.hooks ?? []).filter((h) => !isOurHookCommand(h.command, agent))
    if (kept.length > 0) cleaned.push({ ...g, hooks: kept })
  }

  const newGroup: HookGroup =
    agent === 'claude'
      ? { matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: cmd, timeout: 10 }] }
      : { hooks: [{ type: 'command', command: cmd, timeout: 10 }] }
  cleaned.push(newGroup)

  hooksObj.PreToolUse = cleaned
  const updated = { ...root, hooks: hooksObj }
  mkdirSync(dirname(targetPath), { recursive: true })
  writeFileSync(targetPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
  return { agent, file, installed: true, outdated: false }
}

export function removeHook(paths: QueuePaths, agent: HookAgent): HookStatus {
  const file = hookConfigFile(paths.home, agent)
  if (!existsSync(file)) return { agent, file, installed: false, outdated: false }
  const { root, targetPath } = readTargetJson(file)

  if (agent === 'antigravity') {
    if (!(ANTIGRAVITY_HOOK_KEY in root)) return { agent, file, installed: false, outdated: false }
    const updated = { ...root }
    delete updated[ANTIGRAVITY_HOOK_KEY]
    writeFileSync(targetPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
    return { agent, file, installed: false, outdated: false }
  }

  const hooksObj =
    root.hooks && typeof root.hooks === 'object' && !Array.isArray(root.hooks)
      ? ({ ...(root.hooks as Record<string, unknown>) } as Record<string, unknown>)
      : null
  if (!hooksObj || !Array.isArray(hooksObj.PreToolUse)) {
    return { agent, file, installed: false, outdated: false }
  }

  const cleaned: HookGroup[] = []
  for (const g of hooksObj.PreToolUse as HookGroup[]) {
    const kept = (g.hooks ?? []).filter((h) => !isOurHookCommand(h.command, agent))
    if (kept.length > 0) cleaned.push({ ...g, hooks: kept })
  }
  if (cleaned.length > 0) hooksObj.PreToolUse = cleaned
  else delete hooksObj.PreToolUse

  const updated = { ...root, hooks: hooksObj }
  if (Object.keys(hooksObj).length === 0) delete (updated as Record<string, unknown>).hooks
  writeFileSync(targetPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
  return { agent, file, installed: false, outdated: false }
}
