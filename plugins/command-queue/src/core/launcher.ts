import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { QueuePaths } from './paths.ts'

export const LAUNCHER_NAME = 'command-queue'
const UNSAFE_PATH_CHARS = /["`$%\r\n]/

export function launcherPath(binDir: string, platform: string = process.platform): string {
  return join(binDir, platform === 'win32' ? `${LAUNCHER_NAME}.cmd` : LAUNCHER_NAME)
}

export function validateSafePath(p: string): void {
  if (UNSAFE_PATH_CHARS.test(p)) {
    throw new Error(`path contains unsafe shell characters: ${p}`)
  }
}

/**
 * Installs a cross-platform launcher at `~/.agents/bin/command-queue` (or `.cmd` on Windows)
 * pointing at Orca's Node runtime (`nodePath`) and the plugin's bundled CLI (`cliPath`).
 */
export function installLauncher(
  paths: QueuePaths,
  opts: { nodePath?: string; cliPath: string; platform?: string },
): string {
  const platform = opts.platform ?? process.platform
  const nodePath = opts.nodePath ?? process.execPath
  validateSafePath(nodePath)
  validateSafePath(opts.cliPath)
  mkdirSync(paths.binDir, { recursive: true })

  const target = launcherPath(paths.binDir, platform)
  if (platform === 'win32') {
    const content = [
      '@echo off',
      'setlocal',
      `if not exist "${opts.cliPath}" (`,
      '  echo command-queue: plugin files not found. Open Command Queue in Orca and reinstall the launcher. 1>&2',
      '  exit /b 1',
      ')',
      `"${nodePath}" "${opts.cliPath}" %*`,
      '',
    ].join('\r\n')
    writeFileSync(target, content, 'utf8')
  } else {
    const content = [
      '#!/usr/bin/env sh',
      `if [ ! -f "${opts.cliPath}" ] || [ ! -x "${nodePath}" ]; then`,
      '  echo "command-queue: plugin files not found. Open Command Queue in Orca and reinstall the launcher." >&2',
      '  if [ "$1" = hook ] && [ "$2" = claude ]; then exit 2; fi',
      '  exit 1',
      'fi',
      `exec "${nodePath}" "${opts.cliPath}" "$@"`,
      '',
    ].join('\n')
    writeFileSync(target, content, 'utf8')
    chmodSync(target, 0o755)
  }
  return target
}

export function checkLauncher(
  paths: QueuePaths,
  expectedCliPath: string,
  platform: string = process.platform,
): { installed: boolean; outdated: boolean; path: string } {
  const target = launcherPath(paths.binDir, platform)
  if (!existsSync(target)) return { installed: false, outdated: false, path: target }
  try {
    const text = readFileSync(target, 'utf8')
    return { installed: true, outdated: !text.includes(expectedCliPath), path: target }
  } catch {
    return { installed: false, outdated: false, path: target }
  }
}

export function removeLauncher(paths: QueuePaths): void {
  rmSync(join(paths.binDir, LAUNCHER_NAME), { force: true })
  rmSync(join(paths.binDir, `${LAUNCHER_NAME}.cmd`), { force: true })
}
