/**
 * Live output progress and stall tracker for running commands.
 * Parses progress counters across Vitest, Jest, Playwright, pytest, Go, Cargo, PHPUnit/Pest, and node --test.
 */

import type { OutputProgress } from './types.ts'

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

export type OutputTracker = {
  receive(stream: 'stdout' | 'stderr', chunk: Buffer | string, now?: number): void
  snapshot(): OutputProgress
}

export function createOutputTracker(): OutputTracker {
  let ts = 0
  let lines = 0
  let lastLine: string | null = null
  let done: number | null = null
  let total: number | null = null
  let passed: number | null = null
  let failed: number | null = null
  let pct: number | null = null
  let partial = ''

  const addPass = (n = 1) => {
    passed = (passed ?? 0) + n
    done = (passed ?? 0) + (failed ?? 0)
  }
  const addFail = (n = 1) => {
    failed = (failed ?? 0) + n
    done = (passed ?? 0) + (failed ?? 0)
  }

  const inspectLine = (line: string) => {
    // Playwright: `[12/40] ...`
    const pw = /^\[(\d+)\/(\d+)\]/.exec(line)
    if (pw) {
      done = Number(pw[1])
      total = Number(pw[2])
      if (total > 0) pct = Math.min(100, Math.round((done / total) * 100))
      return
    }
    // Pytest: `[ 45%]` or `[100%]`
    const pyPct = /\[\s*(\d{1,3})%\]\s*$/.exec(line)
    if (pyPct) {
      pct = Math.min(100, Number(pyPct[1]))
    }
    // PHPUnit / ParaTest: `63 / 120 ( 52%)`
    const php = /(\d+)\s*\/\s*(\d+)\s*\(\s*(\d{1,3})%\)/.exec(line)
    if (php) {
      done = Number(php[1])
      total = Number(php[2])
      pct = Math.min(100, Number(php[3]))
      return
    }
    // Vitest / Jest summary lines: `Tests  12 passed | 1 failed (13)` or `Tests: 2 failed, 10 passed, 12 total`
    if (/^\s*Tests?\b/i.test(line)) {
      const p = /(\d+)\s+passed/.exec(line)
      const f = /(\d+)\s+failed/.exec(line)
      const t = /\((\d+)\)|\b(\d+)\s+total/.exec(line)
      if (p) passed = Number(p[1])
      if (f) failed = Number(f[1])
      if (t) total = Number(t[1] ?? t[2])
      if (p || f) {
        done = (passed ?? 0) + (failed ?? 0)
        if (total && total > 0) pct = Math.min(100, Math.round((done / total) * 100))
      }
      return
    }
    // Vitest prints one line for each finished file: `✓ src/a.test.ts (12 tests | 2 failed) 34ms`
    // The pattern gets slow on a very long line, and that would hold up the heartbeat.
    const file = line.length < 1000 ? /(?:^|\s)[✓❯×]\s.*\((\d+) tests?((?:\s*\|[^|)]*)*)\)/.exec(line) : null
    if (file) {
      const count = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(file[2]!)?.[1] ?? 0)
      const bad = count('failed')
      // A new file after a summary belongs to the next run in the same command, and its total is not known.
      total = pct = null
      addPass(Number(file[1]) - bad - count('skipped') - count('todo'))
      if (bad > 0) addFail(bad)
      return
    }
    // Cargo test summary: `test result: ok. 12 passed; 0 failed;`
    const cargo = /test result:.*?(\d+)\s+passed;\s+(\d+)\s+failed/.exec(line)
    if (cargo) {
      passed = (passed ?? 0) + Number(cargo[1])
      failed = (failed ?? 0) + Number(cargo[2])
      done = passed + failed
      return
    }
    // Go test per-case lines
    if (/^---\s+PASS:/.test(line)) {
      addPass(1)
      return
    }
    if (/^---\s+FAIL:/.test(line)) {
      addFail(1)
      return
    }
    // Cargo nextest per-case lines
    if (/^\s*PASS\s+\[\s*[\d.]+s\]/.test(line)) {
      addPass(1)
      return
    }
    if (/^\s*FAIL\s+\[\s*[\d.]+s\]/.test(line)) {
      addFail(1)
      return
    }
    // Node test runner summary (`# pass 12`, `# fail 1`, `# tests 13`)
    const nodePass = /^#\s+pass\s+(\d+)$/.exec(line)
    if (nodePass) {
      passed = Number(nodePass[1])
      done = (passed ?? 0) + (failed ?? 0)
      if (total && total > 0) pct = Math.min(100, Math.round((done / total) * 100))
      return
    }
    const nodeFail = /^#\s+fail\s+(\d+)$/.exec(line)
    if (nodeFail) {
      failed = Number(nodeFail[1])
      done = (passed ?? 0) + (failed ?? 0)
      if (total && total > 0) pct = Math.min(100, Math.round((done / total) * 100))
      return
    }
    const nodeTotal = /^#\s+tests\s+(\d+)$/.exec(line)
    if (nodeTotal) {
      total = Number(nodeTotal[1])
      if (done !== null && total > 0) pct = Math.min(100, Math.round((done / total) * 100))
      return
    }
    // Pytest summary (`12 passed, 1 failed in 3.21s`)
    const pySum = /(\d+)\s+passed(?:,\s+(\d+)\s+failed)?.*\bin\s+[\d.]+s/.exec(line)
    if (pySum) {
      passed = Number(pySum[1])
      if (pySum[2]) failed = Number(pySum[2])
      done = passed + (failed ?? 0)
      return
    }
    // Playwright summary (`12 passed (3.2s)` or `2 failed`)
    const pwPass = /^\s*(\d+)\s+passed\s+\(/.exec(line)
    if (pwPass) {
      passed = Number(pwPass[1])
      done = (passed ?? 0) + (failed ?? 0)
      if (total && total > 0) pct = Math.min(100, Math.round((done / total) * 100))
      return
    }
    const pwFail = /^\s*(\d+)\s+failed$/.exec(line)
    if (pwFail) {
      failed = Number(pwFail[1])
      done = (passed ?? 0) + (failed ?? 0)
      if (total && total > 0) pct = Math.min(100, Math.round((done / total) * 100))
    }
  }

  return {
    receive(_stream, chunk, now = Date.now()) {
      const raw = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      if (raw.length === 0) return
      ts = now
      const cleaned = raw.replace(ANSI, '')
      const combined = partial + cleaned
      const parts = combined.split(/\r\n|\n/)
      partial = parts.pop() ?? ''
      for (const part of parts) {
        const visible = part.split('\r').filter(Boolean).pop()?.trim() ?? ''
        if (!visible) continue
        lines += 1
        lastLine = visible.length > 200 ? `${visible.slice(0, 199)}…` : visible
        inspectLine(visible)
      }
      const trailing = partial.split('\r').filter(Boolean).pop()?.trim() ?? ''
      if (trailing) {
        lastLine = trailing.length > 200 ? `${trailing.slice(0, 199)}…` : trailing
      }
    },
    snapshot(): OutputProgress {
      return {
        ts,
        lastLine,
        lines,
        pct,
        done,
        total,
        passed,
        failed,
      }
    },
  }
}

export function isStalled(output: OutputProgress | null, startedAt: number | null, stallMinutes: number, now = Date.now()): boolean {
  if (stallMinutes <= 0) return false
  const ref = output && output.ts > 0 ? output.ts : startedAt
  if (!ref) return false
  return now - ref >= stallMinutes * 60_000
}
