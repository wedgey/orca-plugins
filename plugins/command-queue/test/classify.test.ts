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

  const queues = (command: string) => findUnqueuedHeavy(command)?.queue ?? null

  for (const command of [
    'npx vitest run a/x.test.ts',
    'vitest run a.test.ts b.test.ts',
    'vitest run a.test.ts:42 a.test.ts:50 b.test.ts',
    'pytest a.py::test_one a.py::test_two "a.py::test_three[x-1]"',
    'vitest run a.test.ts -t "some long name"',
    'vitest run --project web a.test.ts',
    'vitest run --config x a.test.ts',
    'vitest run --testTimeout 60000 --reporter dot --bail 1 a.test.ts',
    'vitest run --coverage --coverage.include src/a.ts a.test.ts',
    'vitest run a.test.ts > "$LOG" 2>&1 | tail -5',
    'vitest run "app/[slug]/page.test.tsx"',
    'pnpm test a.test.ts',
    'pnpm test -- run a.test.ts',
    'node --import tsx --test a.test.ts',
    'php artisan test tests/Feature/FooTest.php',
    'mix test test/foo_test.exs:42',
    'bash -c "npx vitest run a.test.ts"',
    'pnpm --filter web dev',
    'pnpm --filter test dev',
    'pnpm -F web test:watch',
    'pnpm --filter web test --watch',
    'pnpm --filter web typecheck -w',
    'pnpm --filter ui build -w',
    'npm run build -- -w',
    'vitest --ui',
    'npx vitest run \\\n  --reporter=dot \\\n  a.test.ts',
    'pnpm --filter web exec -- vitest run a.test.ts',
    'pnpm --filter web test a.test.ts',
    'pnpm --filter web exec vitest run a.test.ts',
    'pnpm --filter web exec vitest dev',
    'pnpm --filter web add zod',
    'turbo dev --filter test',
    'turbo watch test --filter web',
    'turbo --filter web watch test',
    'turbo --concurrency 2 watch build',
    'turbo run test --filter web -- --ui',
    'turbo run typecheck --filter web -- -w',
  ]) it(`skips the queue: ${command}`, () => assert.equal(queues(command), null))

  for (const command of [
    'npx vitest run a/x.test.ts apps/web/features/people',
    'npx vitest run apps/web/features/people',
    'npx vitest run -t name',
    'vitest run -t a.test.ts',
    'vitest run a.test.ts b.test.ts c.test.ts',
    'pytest -k login',
    'mocha --grep=login',
    'jest --testNamePattern login',
    'vitest run --config vitest.config.ts',
    'vitest run --setupFiles ./setup.ts',
    'vitest run --coverage.include src/a.ts',
    'jest --findRelatedTests src/a.ts',
    'vitest related src/a.ts',
    'vitest run src/*.test.ts',
    'vitest run "src/**/a.test.ts"',
    'vitest run {a,b,c}.test.ts',
    'vitest run $f',
    'vitest run "$DIR/a.test.ts"',
    'vitest run a.test.ts $(git diff --name-only)',
    'vitest run a.test.ts "`cat files`"',
    'pnpm test -- -t name',
    'pnpm test a.test.ts src/people',
    'pnpm typecheck',
    'node --test test/',
    'node --test --test-name-pattern login',
    'php artisan test --filter=Login',
    'swift test --filter Login',
    'dotnet test --filter Login',
    'bash -c "cd web && npx vitest run a.test.ts features/people"',
    '$(npm bin)/vitest run',
    'OUT=$(mktemp) pnpm test',
    'echo $(pnpm test)',
    'pnpm --filter web typecheck',
    'pnpm --filter=web test',
    'pnpm -F web build',
    'pnpm --filter "./apps/*" run test',
    'pnpm test --filter web',
    'pnpm --filter web test features/people',
    'pnpm --filter web exec tsc --noEmit',
    'pnpm --filter web exec vitest run',
    'bun --filter web test',
    'turbo run typecheck --filter=web',
    'turbo --filter web build',
    'npm run build -w web',
    'pnpm --filter web exec -- vitest run',
    'pnpm --filter web exec --no-bail tsc',
    'pnpm --filter web \\\n  typecheck',
    'npx \\\n  vitest run',
    'bash -c "npx vitest \\\n run"',
    'turbo run test -- --coverage',
    'vitest run --watch=false',
    'npm test -- --watchAll=false',
    'jest -w 4',
    'pnpm test -w 4',
    'mocha --ui tdd',
    'turbo run typecheck --ui=stream',
    'mocha --file setup.js',
    'vitest run test.ts',
    'vitest run .test.ts',
  ]) it(`queues: ${command}`, () => assert.equal(queues(command), 'tests'))

  it('lets the config exempt a small package', () => {
    const cfg = parseQueueConfig(JSON.stringify({ light: ['pnpm --filter tiny typecheck'] }))
    assert.equal(findUnqueuedHeavy('pnpm --filter tiny typecheck', cfg), null)
    assert.equal(findUnqueuedHeavy('pnpm --filter web typecheck', cfg)?.queue, 'tests')
    assert.equal(findUnqueuedHeavy('pnpm --filter web e2e')?.queue, 'e2e')
  })

  it('does not queue a command that the queue already runs', () => {
    assert.equal(queues('command-queue run --queue=tests -- bash -c "npx vitest run features/people"'), null)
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
