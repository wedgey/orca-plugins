import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import os from 'node:os'
import { normalizeConfig } from '../src/core/config.ts'
import { runQueuedCommand } from '../src/core/runner.ts'
import { applyRunBudget } from '../src/core/run-budget.ts'

const budget = { workers: 2, turboConcurrency: 2, apiShards: 2 }

describe('laptop run budget', () => {
  it('caps known argv flags and preserves a smaller explicit request', () => {
    for (const [command, expected] of [
      [['vitest', 'run', 'file with spaces.test.ts', '--maxWorkers=20'], ['vitest', 'run', 'file with spaces.test.ts', '--maxWorkers=2']],
      [['jest', '--maxWorkers', '20'], ['jest', '--maxWorkers', '2']],
      [['playwright', 'test', '--workers=50%'], ['playwright', 'test', '--workers=2']],
      [['node', '--test', '--test-concurrency=10', 'a.test.mjs'], ['node', '--test', '--test-concurrency=2', 'a.test.mjs']],
      [['turbo', 'run', 'build', '--parallel', '--concurrency=20'], ['turbo', 'run', 'build', '--concurrency=2']],
      [['vitest', 'run', '--maxWorkers=1'], ['vitest', 'run', '--maxWorkers=1']],
      [['pnpm', '--filter', 'admin', 'exec', 'vitest', 'run'], ['pnpm', '--filter', 'admin', 'exec', 'vitest', 'run', '--maxWorkers=2']],
    ]) {
      assert.deepEqual(applyRunBudget(command!, {}, budget).command, expected)
    }
  })

  it('exports cooperating budgets without increasing smaller env limits', () => {
    const result = applyRunBudget(['node', '-e', 'console.log(1)'], { VITEST_MAX_WORKERS: '1', TURBO_CONCURRENCY: '20' }, budget)
    assert.equal(result.env.VITEST_MAX_WORKERS, '1')
    assert.equal(result.env.TURBO_CONCURRENCY, '2')
    assert.equal(result.env.COMMAND_QUEUE_MAX_WORKERS, '2')
    assert.equal(result.env.COMMAND_QUEUE_API_SHARDS, '2')
    assert.deepEqual(result.command, ['node', '-e', 'console.log(1)'])
    assert.deepEqual(applyRunBudget(['turbo', 'run', 'build'], { TURBO_CONCURRENCY: '1' }, budget).command,
      ['turbo', 'run', 'build', '--concurrency=1'])
    assert.deepEqual(applyRunBudget(['vitest', 'run'], { VITEST_MAX_WORKERS: '1' }, budget).command,
      ['vitest', 'run', '--maxWorkers=1'])
  })

  it('adapts a simple queued shell command but leaves compound shell text intact', () => {
    assert.deepEqual(applyRunBudget(['bash', '-c', 'pnpm exec vitest run'], {}, budget).command,
      ['bash', '-c', "'pnpm' 'exec' 'vitest' 'run' '--maxWorkers=2'"])
    const compound = ['bash', '-c', 'cd app && pnpm verify:all > result.log']
    assert.deepEqual(applyRunBudget(compound, {}, budget).command, compound)
    assert.deepEqual(applyRunBudget(['turbo', 'run', 'test', '--', '--parallel'], {}, budget).command,
      ['turbo', 'run', 'test', '--concurrency=2', '--', '--parallel'])
  })

  it('passes the configured budget to the real child process', { skip: process.platform !== 'darwin' }, async () => {
    const home = mkdtempSync(join(os.tmpdir(), 'cq-budget-child-'))
    const file = join(home, 'observed.json')
    try {
      const code = await runQueuedCommand({
        queue: 'tests', priority: 'normal', timeoutMs: 2000,
        config: normalizeConfig({ profile: 'claude-macos', workerBudget: 2, turboConcurrency: 2 }),
        env: { ...process.env, HOME: home },
        command: [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify({workers:process.env.VITEST_MAX_WORKERS,turbo:process.env.TURBO_CONCURRENCY,shards:process.env.COMMAND_QUEUE_API_SHARDS}))`],
      })
      assert.equal(code, 0)
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { workers: '2', turbo: '2', shards: '2' })
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})
