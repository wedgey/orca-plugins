import { availableParallelism } from 'node:os'
import { basename } from 'node:path'
import { shellQuote, shellWords } from './shell.ts'

export type RunBudget = { workers: number; turboConcurrency: number; apiShards: number }

function limited(raw: string | undefined, cap: number): number {
  if (raw && /^\d+$/.test(raw) && Number(raw) > 0) return Math.min(Number(raw), cap)
  if (raw && /^\d+%$/.test(raw)) return Math.min(Math.max(1, Math.floor(availableParallelism() * Number(raw.slice(0, -1)) / 100)), cap)
  return cap
}

function capFlag(args: string[], names: string[], cap: number, insertAt?: number): string[] {
  let seen = false
  const result = [...args]
  const end = result.indexOf('--') < 0 ? result.length : result.indexOf('--')
  for (let i = 0; i < end; i += 1) {
    const equal = result[i]!.indexOf('=')
    const name = equal < 0 ? result[i]! : result[i]!.slice(0, equal)
    if (!names.includes(name)) continue
    seen = true
    if (equal >= 0) result[i] = `${name}=${limited(result[i]!.slice(equal + 1), cap)}`
    else {
      if (!result[i + 1] || result[i + 1]!.startsWith('-')) throw new Error(`Missing value for ${name}`)
      result[i + 1] = String(limited(result[i + 1], cap))
      i += 1
    }
  }
  if (!seen) result.splice(insertAt ?? end, 0, `${names[0]}=${cap}`)
  return result
}

/** Only known argv and literal single shell commands are rewritten. Arbitrary scripts inherit env. */
function budgetArgv(command: string[], budget: RunBudget & { vitestWorkers?: number }, depth = 0): string[] {
  if (depth > 8 || command.length === 0) return [...command]
  const tool = basename(command[0]!).replace(/\.(?:cmd|exe)$/, '')
  if (/^(?:ba|z|da)?sh$/.test(tool) && /^-l?c$/.test(command[1] ?? '') && command.length === 3) {
    const body = command[2]!
    // shellWords deliberately doesn't expand globs; quoting them would change the original command.
    const words = /[*?\[\]{}]/.test(body) ? null : shellWords(body)
    if (!words) return [...command]
    const next = budgetArgv(words, budget, depth + 1)
    return next.some((word, i) => word !== words[i]) || next.length !== words.length
      ? [command[0]!, command[1]!, next.map(shellQuote).join(' ')] : [...command]
  }
  if (['pnpm', 'npm', 'yarn', 'bun', 'npx', 'bunx'].includes(tool)) {
    let at = 1
    const valued = new Set(['--filter', '-F', '--dir', '-C', '--prefix', '--workspace', '--cwd'])
    if (tool === 'npm') valued.add('-w')
    while (command[at]?.startsWith('-')) at += valued.has(command[at]!) ? 2 : 1
    if (['npx', 'bunx'].includes(tool)) at = 1
    else if (['exec', 'dlx'].includes(command[at] ?? '')) at += 1
    else if (!['vitest', 'jest', 'playwright', 'turbo', 'node'].includes(command[at] ?? '')) return [...command]
    const inner = budgetArgv(command.slice(at), budget, depth + 1)
    return [...command.slice(0, at), ...inner]
  }
  if (tool === 'vitest') return capFlag(command, ['--maxWorkers'], budget.vitestWorkers ?? budget.workers)
  if (tool === 'jest' && !command.some(a => a === '--runInBand' || a === '-i')) return capFlag(command, ['--maxWorkers', '-w'], budget.workers)
  if (tool === 'playwright' && command[1] === 'test') return capFlag(command, ['--workers', '-j'], budget.workers)
  if (tool === 'node' && command.includes('--test')) return capFlag(command, ['--test-concurrency'], budget.workers, 1)
  if (tool === 'turbo') {
    const end = command.indexOf('--') < 0 ? command.length : command.indexOf('--')
    const serializable = [...command.slice(0, end).filter(a => a !== '--parallel' && a !== '--parallel=true' && a !== '--parallel=false'), ...command.slice(end)]
    return capFlag(serializable, ['--concurrency'], budget.turboConcurrency)
  }
  return [...command]
}

export function applyRunBudget(command: string[], env: NodeJS.ProcessEnv, budget: RunBudget): { command: string[]; env: NodeJS.ProcessEnv } {
  const workers = limited(env.COMMAND_QUEUE_MAX_WORKERS, budget.workers)
  const turboConcurrency = limited(env.COMMAND_QUEUE_TURBO_CONCURRENCY, budget.turboConcurrency)
  const apiShards = limited(env.COMMAND_QUEUE_API_SHARDS, budget.apiShards)
  const resultEnv = {
    ...env,
    COMMAND_QUEUE_MAX_WORKERS: String(workers),
    COMMAND_QUEUE_TURBO_CONCURRENCY: String(turboConcurrency),
    COMMAND_QUEUE_API_SHARDS: String(apiShards),
    VITEST_MAX_WORKERS: String(limited(env.VITEST_MAX_WORKERS, workers)),
    TURBO_CONCURRENCY: String(limited(env.TURBO_CONCURRENCY, turboConcurrency)),
  }
  return { command: budgetArgv(command, { workers, turboConcurrency: Number(resultEnv.TURBO_CONCURRENCY), apiShards,
    vitestWorkers: Number(resultEnv.VITEST_MAX_WORKERS) }), env: resultEnv }
}
