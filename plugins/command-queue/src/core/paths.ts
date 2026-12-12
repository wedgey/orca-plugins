import { homedir } from 'node:os'
import { join } from 'node:path'

export type QueuePaths = {
  home: string
  root: string
  config: string
  broker: string
  backup: string
  stateDir: string
  /** Canonical machine gate: independent of project/legacy queue overrides. */
  machineStateDir: string
  binDir: string
  skillDir: string
}

export const PROTOCOL_VERSION = 1
export const HOME_ENV = 'COMMAND_QUEUE_HOME'
export const STATE_DIR_ENV = 'COMMAND_QUEUE_DIR'

export function resolveHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOME || env.USERPROFILE || homedir()
}

export function resolveStateDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = resolveHome(env),
  platform: string = process.platform,
): string {
  const explicit = env[STATE_DIR_ENV]?.trim()
  if (explicit) return explicit
  if (platform === 'linux') {
    return join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'command-queue')
  }
  const root = env[HOME_ENV]?.trim() || join(home, '.agents', 'command-queue')
  return join(root, 'state')
}

export function resolvePaths(
  env: NodeJS.ProcessEnv = process.env,
  home: string = resolveHome(env),
  platform: string = process.platform,
): QueuePaths {
  const root = env[HOME_ENV]?.trim() || join(home, '.agents', 'command-queue')
  return {
    home,
    root,
    config: join(root, 'config.json'),
    broker: join(root, 'broker.json'),
    backup: join(root, 'backup'),
    stateDir: resolveStateDir(env, home, platform),
    machineStateDir: join(home, '.agents', 'command-queue', 'machine-state'),
    binDir: join(home, '.agents', 'bin'),
    skillDir: join(home, '.agents', 'skills', 'command-queue'),
  }
}

export function queueDir(stateDir: string, name: string): string {
  return join(stateDir, `v${PROTOCOL_VERSION}`, name)
}

export const validQueueName = (name: string): boolean => /^[A-Za-z0-9_-]+$/.test(name)
