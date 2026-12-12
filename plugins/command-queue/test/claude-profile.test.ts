import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { commandHead, findUnqueuedHeavy, heavyQueue } from '../src/core/classify.ts'

describe('Claude machine profile classification', () => {
  it('queues filtered and scoped work, including the project verify and API entrypoints', () => {
    const commands = [
      'pnpm --filter @project/admin test',
      'pnpm --filter @project/admin exec vitest run src/foo.test.ts',
      'pnpm exec vitest related --run src/a.ts',
      'pnpm exec turbo run typecheck --filter=@project/admin',
      'node scripts/verify.mjs all',
      'node scripts/api-test-parallel.mjs --files tests/unit/a.spec.ts',
      'node ace test --files=tests/unit/a.spec.ts',
      'pnpm lint',
      'pnpm -w test',
      'pnpm -w lint',
      'pnpm -w typecheck',
      'pnpm -w build',
      'jest -w 8',
      'pnpm exec vitest run --watch=false',
      'pnpm exec jest --watchAll=false',
      'pnpm test --watch=false',
      'node --test scripts/lib/a.test.mjs',
      'pytest tests/test_a.py::test_one',
    ]
    for (const command of commands) {
      assert.equal(heavyQueue(commandHead(command), null, true), 'tests', command)
    }
    assert.equal(findUnqueuedHeavy('cd apps/api && node ace test --files=a.spec.ts', null, true)?.queue, 'tests')
  })

  it('keeps interactive watchers and harmless inspection outside the queue', () => {
    for (const command of ['vitest --watch', 'vitest dev', 'pnpm test:watch', 'pnpm test --help', 'git status', 'node -e "console.log(1)"']) {
      assert.equal(heavyQueue(commandHead(command), null, true), null, command)
    }
    assert.equal(heavyQueue(commandHead('pnpm --filter app test')), null)
  })
})
