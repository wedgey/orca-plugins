import { findUnqueuedHeavy, queuedForm, typedQueued } from './classify.ts'
import { loadEffectiveQueueRules } from './config.ts'
import type { QueueConfig } from './types.ts'
import { waitLoopReason } from './wait-loop.ts'

export type ClaudeMachineDecision = { pass: true } | { deny: string } | { command: string }

/** Shared by the real Claude PreToolUse hook and Orca's terminal hook. Never grants permission. */
export function decideClaudeMachineCommand(opts: {
  command: string
  cwd: string
  config: QueueConfig
  env: NodeJS.ProcessEnv
  launcher: string
  background?: boolean
}): ClaudeMachineDecision {
  const waiting = waitLoopReason(opts.command, opts.background)
  if (waiting) return { deny: waiting }
  const typed = typedQueued(opts.command)
  if (typed && 'error' in typed) return { deny: `Cannot inspect queued command: ${typed.error}` }
  const rules = loadEffectiveQueueRules(opts.cwd, opts.env, opts.config)
  const heavy = findUnqueuedHeavy(opts.command, rules, true)
  if (!heavy) return { pass: true }
  return { command: queuedForm(opts.command, heavy.queue, opts.launcher) }
}
