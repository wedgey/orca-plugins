import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  classifyQueued,
  commandHead,
  dupeKey,
  extractMatchingCommand,
  findUnqueuedHeavy,
  heavyQueue,
  parseQueueConfig,
  queuedForm,
  triage,
  typedQueued,
} from '../src/core/classify.ts'
import { commandSegments, shellWords } from '../src/core/shell.ts'
import { waitLoopReason } from '../src/core/wait-loop.ts'

describe('shell & classify', () => {
  it('strips wrappers and classifies heavy suites across ecosystems', () => {
    assert.equal(heavyQueue(commandHead('timeout 300 env NODE_ENV=test pnpm test')), 'tests')
    assert.equal(heavyQueue(commandHead('npx vitest run')), 'tests')
    assert.equal(heavyQueue(commandHead('uv run pytest')), 'tests')
    assert.equal(heavyQueue(commandHead('cargo test')), 'tests')
    assert.equal(heavyQueue(commandHead('go test ./...')), 'tests')
    assert.equal(heavyQueue(commandHead('dotnet test')), 'tests')
    assert.equal(heavyQueue(commandHead('php artisan test')), 'tests')
    assert.equal(heavyQueue(commandHead('pnpm exec playwright test tests/login.spec.ts')), 'e2e')
    assert.equal(heavyQueue(commandHead('pnpm run e2e:smoke')), 'e2e')
    assert.equal(heavyQueue(commandHead('tsc --noEmit')), 'tests')
    assert.equal(heavyQueue(commandHead('next build')), 'tests')
    assert.equal(heavyQueue(commandHead('npm run check')), 'tests')
    assert.equal(heavyQueue(commandHead('pnpm verify')), 'tests')
    assert.equal(heavyQueue(commandHead('pnpm checks')), 'tests')
  })

  it('exempts scoped unit tests, watch modes, and help/list commands', () => {
    assert.equal(heavyQueue(commandHead('vitest run src/foo.test.ts')), null)
    assert.equal(heavyQueue(commandHead('pytest tests/test_auth.py::test_login')), null)
    assert.equal(heavyQueue(commandHead('cargo test -p core')), null)
    assert.equal(heavyQueue(commandHead('go test ./pkg/auth')), null)
    assert.equal(heavyQueue(commandHead('vitest --watch')), null)
    assert.equal(heavyQueue(commandHead('vitest dev')), null)
    assert.equal(heavyQueue(commandHead('pytest --collect-only')), null)
    assert.equal(heavyQueue(commandHead('pnpm test --help')), null)
    // E2E is never exempted by file scoping
    assert.equal(heavyQueue(commandHead('playwright test e2e/auth.spec.ts')), 'e2e')
  })

  it('applies repo queue config with light winning over heavy', () => {
    const cfg = parseQueueConfig(
      JSON.stringify({
        heavy: { tests: ['pnpm verify'], e2e: ['pnpm e2e:video'] },
        light: ['pnpm verify', 'pnpm build:docs'],
      }),
    )
    assert.equal(heavyQueue(commandHead('pnpm verify --all'), cfg), null)
    assert.equal(heavyQueue(commandHead('pnpm e2e:video'), cfg), 'e2e')
    assert.equal(heavyQueue(commandHead('pnpm build:docs'), cfg), null)
  })

  it('detects unqueued heavy commands inside chained and bash -c commands', () => {
    const match = findUnqueuedHeavy('cd apps/web && bash -c "pnpm test"')
    assert.equal(match?.queue, 'tests')
    assert.equal(classifyQueued('/home/u/.agents/bin/command-queue run --queue=e2e -- playwright test'), 'e2e')
    assert.equal(findUnqueuedHeavy('command-queue run --queue=tests -- pnpm test'), null)
  })

  it('normalizes duplicate keys ignoring trailing pipes and redirects', () => {
    assert.equal(dupeKey('pnpm test 2>&1 | tail -n 20'), dupeKey('pnpm test'))
  })

  it('blocks foreground wait loops but allows them in background', () => {
    assert.ok(waitLoopReason('while true; do sleep 5; done', false))
    assert.ok(waitLoopReason('sleep 45 && echo done', false))
    assert.ok(waitLoopReason('gh run watch 123', false))
    assert.equal(waitLoopReason('while true; do sleep 5; done', true), null)
    assert.equal(waitLoopReason('echo "while true; do sleep 5; done"', false), null)
  })

  it('respects bypass env and anti-laundering unwrapping', () => {
    assert.deepEqual(triage('pnpm test', false, { COMMAND_QUEUE_HOOKS: 'off' }), { pass: true })
    assert.deepEqual(triage('COMMAND_QUEUE_HOOKS=off pnpm test', false, {}), { pass: true })
    assert.deepEqual(typedQueued('command-queue run --queue=tests -- bash -c "pnpm test"'), { body: 'pnpm test' })
    const nested = typedQueued('command-queue run --queue=tests -- bash -c "command-queue run -- pnpm test"')
    assert.ok(nested && 'error' in nested)
  })

  it('formats queued commands for POSIX and PowerShell', () => {
    const posix = queuedForm("pnpm test -- 'a'", 'tests', '/Users/me/.agents/bin/command-queue')
    assert.ok(posix.includes('/Users/me/.agents/bin/command-queue run --queue=tests -- bash -c '))
    const ps = queuedForm('pnpm test', 'tests', 'C:/Users/me/.agents/bin/command-queue.cmd', { powershell: true })
    assert.ok(ps.startsWith('& "C:/Users/me/.agents/bin/command-queue.cmd" run --queue=tests -- pwsh'))
  })

  it('tokenizes segments and shell words safely', () => {
    assert.deepEqual(commandSegments('echo "a && b" && pnpm test'), ['echo "a && b"', 'pnpm test'])
    assert.deepEqual(shellWords(`node 'queue.mjs' run -- "hello world"`), ['node', 'queue.mjs', 'run', '--', 'hello world'])
    assert.equal(shellWords('pnpm test && rm -rf /'), null)
  })

  it('extracts only the matching lane command for lane item titles', () => {
    assert.equal(
      extractMatchingCommand(
        "bash -c 'cd /workspace/command-queue && RUN=1 npm run check && orca plugin validate .'",
        null,
        'tests',
      ),
      'npm run check',
    )
    assert.equal(
      extractMatchingCommand(
        'bash -c cd /workspace/command-queue && npm run check && echo done',
        null,
        'tests',
      ),
      'npm run check',
    )
    assert.equal(
      extractMatchingCommand(
        'cd apps/web && NODE_ENV=test pnpm test 2>&1 | tail -n 30',
        null,
        'tests',
      ),
      'pnpm test',
    )
    const customRules = parseQueueConfig(JSON.stringify({ heavy: { 'db-migrate': ['pnpm db:migrate'] } }))
    assert.equal(
      extractMatchingCommand(
        'mkdir -p tmp && pnpm db:migrate --schema=public && echo ok',
        customRules,
        'db-migrate',
      ),
      'pnpm db:migrate --schema=public',
    )
    assert.equal(
      extractMatchingCommand(
        'git fetch && npx playwright test tests/checkout.spec.ts && echo done',
        null,
        'e2e',
      ),
      'npx playwright test tests/checkout.spec.ts',
    )
  })
})
