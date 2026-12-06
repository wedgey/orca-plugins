/**
 * Detects foreground Bash/shell commands that block an agent turn by polling or sleeping.
 */

import { codeOnly, segments, shellBodies } from './shell.ts'

const LONG_SLEEP_SECONDS = 30
const WATCHER_MAX_CODE = 4000
const WATCHERS = [
  /(?<![\w./-])gh\s+pr\s+checks\b[^;&|]*--watch/,
  /(?<![\w./-])gh\s+run\s+watch\b/,
  /(?:^|[;&|(]\s*)(?:timeout\s+\S+\s+)?watch\s+\S/,
  /(?<![\w./-])tail\s+(?:-\w*[fF]\w*|--follow\S*)[^;&|]*\|\s*grep\b[^;&|]*(?:\s-\w*m|--max-count)/,
]
const SEPARATOR = /^[;&|()]$/

const UNIT_SECONDS: Record<string, number> = { '': 1, s: 1, m: 60, h: 3600, d: 86400 }

export const WAIT_LOOP_REASON =
  'Do not block the turn by sleeping or polling. Run the command in the background and wait for its completion notice.'

function sleepsInLoop(code: string): boolean {
  const tokens = code.match(/[^\s;&|()]+|[;&|()]/g) ?? []
  let armed = false
  let slept = false
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i] === 'do') {
      armed = true
      slept = false
    } else if (tokens[i] === 'sleep' && armed && tokens[i + 1] && !SEPARATOR.test(tokens[i + 1] ?? '')) {
      slept = true
    } else if (tokens[i] === 'done') {
      if (armed && slept) return true
      armed = false
    }
  }
  return false
}

function sleepSeconds(segment: string): number {
  const [head, ...args] = segment.split(/\s+/)
  if (head !== 'sleep' || args.length === 0) return 0
  let total = 0
  for (const arg of args) {
    const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(arg)
    if (!m?.[1]) return 0
    total += Number(m[1]) * (UNIT_SECONDS[m[2] ?? ''] ?? 0)
  }
  return total
}

function waits(code: string): boolean {
  const parts = segments(code)
  return (
    sleepsInLoop(code) ||
    (code.length <= WATCHER_MAX_CODE && WATCHERS.some((re) => re.test(code))) ||
    (parts.length > 1 && parts.some((s) => sleepSeconds(s) >= LONG_SLEEP_SECONDS))
  )
}

export function waitLoopReason(command: string, runInBackground: boolean | undefined, bypassHint = ''): string | null {
  if (runInBackground === true) return null
  const found = [command, ...shellBodies(command)].some((text) => waits(codeOnly(text)))
  return found ? `${WAIT_LOOP_REASON} ${bypassHint}`.trim() : null
}
