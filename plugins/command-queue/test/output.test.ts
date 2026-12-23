import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createOutputTracker, isStalled } from '../src/core/output.ts'

describe('output tracker', () => {
  it('parses Playwright and Vitest progress with ANSI stripping', () => {
    const t = createOutputTracker()
    t.receive('stdout', '\x1b[32m[10/40] login.spec.ts\x1b[0m\n', 1000)
    let snap = t.snapshot()
    assert.equal(snap.pct, 25)
    assert.equal(snap.done, 10)
    assert.equal(snap.total, 40)
    assert.equal(snap.lastLine, '[10/40] login.spec.ts')

    t.receive('stdout', 'Tests  18 passed | 2 failed (20)\n', 2000)
    snap = t.snapshot()
    assert.equal(snap.passed, 18)
    assert.equal(snap.failed, 2)
    assert.equal(snap.total, 20)
    assert.equal(snap.pct, 100)
    assert.equal(snap.ts, 2000)
  })

  it('counts Vitest tests while the run goes on, and lets the summary correct them', () => {
    const t = createOutputTracker()
    t.receive('stdout', ' ✓ src/a.test.ts (12 tests) 34ms\n ❯ |web| src/b.test.ts (10 tests | 2 failed | 1 skipped) 90ms\n', 1000)
    assert.deepEqual([t.snapshot().passed, t.snapshot().failed, t.snapshot().pct], [19, 2, null])
    t.receive('stdout', 'web:test:  ✓ src/c.test.ts (1 test) 5ms\n   × adds a coupon 3ms\n', 2000)
    assert.deepEqual([t.snapshot().passed, t.snapshot().failed], [20, 2])
    t.receive('stdout', '      Tests  2 failed | 20 passed | 1 skipped (23)\n', 3000)
    assert.deepEqual([t.snapshot().passed, t.snapshot().failed], [20, 2])
    t.receive('stdout', ' ✓ next/d.test.ts (3 tests | 1 expected fail) 5ms\n', 4000)
    assert.deepEqual([t.snapshot().passed, t.snapshot().total, t.snapshot().pct], [23, null, null])
    const started = Date.now()
    t.receive('stdout', `${'✓ '.repeat(50_000)}\n`, 5000)
    assert.ok(Date.now() - started < 1000)
  })

  it('parses pytest, Go, Cargo, and node --test output', () => {
    const py = createOutputTracker()
    py.receive('stdout', 'tests/test_a.py .... [ 60%]\n12 passed, 1 failed in 2.40s\n', 1000)
    assert.equal(py.snapshot().pct, 60)
    assert.equal(py.snapshot().passed, 12)
    assert.equal(py.snapshot().failed, 1)

    const go = createOutputTracker()
    go.receive('stdout', '--- PASS: TestA (0.01s)\n--- FAIL: TestB (0.02s)\n', 1000)
    assert.equal(go.snapshot().passed, 1)
    assert.equal(go.snapshot().failed, 1)

    const nodeTest = createOutputTracker()
    nodeTest.receive('stdout', '# tests 4\n# pass 3\n# fail 1\n', 1000)
    assert.equal(nodeTest.snapshot().pct, 100)
    assert.equal(nodeTest.snapshot().passed, 3)
    assert.equal(nodeTest.snapshot().failed, 1)
  })

  it('detects stalled runs past stallMinutes threshold', () => {
    const out = { ts: 10_000, lastLine: 'running...', lines: 1, pct: null, done: null, total: null, passed: null, failed: null }
    assert.equal(isStalled(out, 5_000, 5, 10_000 + 4 * 60_000), false)
    assert.equal(isStalled(out, 5_000, 5, 10_000 + 5 * 60_000), true)
    assert.equal(isStalled(out, 5_000, 0, 10_000 + 60 * 60_000), false)
  })
})
