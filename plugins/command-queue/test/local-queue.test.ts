import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { DEFAULT_CONFIG } from '../src/core/config.ts'
import {
  cancelLocalTicket,
  findLocalDuplicate,
  listLocalHolders,
  listLocalTickets,
  moveLocalTicket,
  releaseLocalSlot,
  snapshotLocalQueues,
  stopLocalSlot,
  tryClaimLocalSlot,
  writeLocalTicket,
} from '../src/core/local-queue.ts'
import { queueDir } from '../src/core/paths.ts'

describe('local file-backed queue', () => {
  it('claims atomic slots, detects duplicates, reorders waiters within priority, and guards stop', () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-local-'))
    try {
      const dir = queueDir(tmp, 'tests')
      const now = Date.now()

      const claimed0 = tryClaimLocalSlot(dir, 0, {
        pid: process.pid,
        startTime: null,
        cwd: '/repo/a',
        command: 'pnpm test',
        priority: 'normal',
        slots: 2,
        acquiredAt: now,
      })
      assert.equal(claimed0, true)
      // Same slot cannot be double-claimed while live
      const doubleClaim = tryClaimLocalSlot(dir, 0, {
        pid: process.pid,
        startTime: null,
        cwd: '/repo/b',
        command: 'pnpm build',
        priority: 'normal',
        slots: 2,
        acquiredAt: now,
      })
      assert.equal(doubleClaim, false)

      // Duplicate check sees running holder
      const dupe = findLocalDuplicate(dir, { command: 'pnpm test', cwd: '/repo/a' })
      assert.equal(dupe?.where, 'running')

      // Stop refuses when expectedPid does not match (race guard)
      const refused = stopLocalSlot(tmp, 'tests', 0, { expectedPid: process.pid + 99999 })
      assert.equal(refused.ok, false)
      assert.match(refused.reason ?? '', /changed hands/)

      // Reorder waiters within same priority; never cross priority tiers
      const gateFile = join(dir, 'tickets', `gate-${now}-100.json`)
      const n1File = join(dir, 'tickets', `normal-${now + 1}-${process.pid}.json`)
      const n2File = join(dir, 'tickets', `normal-${now + 2}-${process.pid}.json`)
      writeLocalTicket(dir, gateFile, {
        pid: process.pid,
        startTime: null,
        cwd: '/repo/g',
        command: 'gate-run',
        priority: 'gate',
        slots: 2,
        createdAt: now,
      })
      writeLocalTicket(dir, n1File, {
        pid: process.pid,
        startTime: null,
        cwd: '/repo/1',
        command: 'n1',
        priority: 'normal',
        slots: 2,
        createdAt: now + 1,
      })
      writeLocalTicket(dir, n2File, {
        pid: process.pid,
        startTime: null,
        cwd: '/repo/2',
        command: 'n2',
        priority: 'normal',
        slots: 2,
        createdAt: now + 2,
      })

      // Normal ticket cannot pass gate ticket
      const cross = moveLocalTicket(tmp, `normal-${now + 1}-${process.pid}`, 'up')
      assert.equal(cross.ok, false)
      assert.match(cross.reason ?? '', /cannot pass a gate run/)

      // Second normal ticket can move to top of normal tier
      const moved = moveLocalTicket(tmp, `normal-${now + 2}-${process.pid}`, 'top')
      assert.equal(moved.ok, true)
      const tickets = listLocalTickets(dir)
      assert.deepEqual(
        tickets.map((t) => t.command),
        ['gate-run', 'n2', 'n1'],
      )

      const snap = snapshotLocalQueues({ stateDir: tmp, config: DEFAULT_CONFIG, sampleCpu: false })
      assert.equal(snap.length, 1)
      assert.equal(snap[0]!.holders.length, 1)
      assert.equal(snap[0]!.waiters.length, 3)

      releaseLocalSlot(dir, 0, process.pid)
      assert.equal(listLocalHolders(dir).length, 0)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('ends a waiting run when its ticket is cancelled', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-local-cancel-'))
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const exited = new Promise((resolve) => child.once('exit', resolve))
    try {
      const dir = queueDir(join(tmp, 'state'), 'tests')
      const ticket = `normal-1000-${child.pid}`
      writeLocalTicket(dir, join(dir, 'tickets', `${ticket}.json`), {
        pid: child.pid!, startTime: null, cwd: '/a', command: 'run-a', priority: 'normal', slots: 1, createdAt: 1000,
      })
      assert.match(cancelLocalTicket(join(tmp, 'state'), 'normal-1-1').reason ?? '', /no longer waits/)
      assert.equal(cancelLocalTicket(join(tmp, 'state'), ticket).ok, true)
      await exited
    } finally {
      child.kill('SIGKILL')
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('reclaims dead locks automatically', () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-dead-'))
    try {
      const dir = queueDir(tmp, 'tests')
      const deadPid = 9999999
      const ok1 = tryClaimLocalSlot(dir, 0, {
        pid: deadPid,
        startTime: null,
        cwd: '/repo/dead',
        command: 'dead-run',
        priority: 'normal',
        slots: 1,
        acquiredAt: Date.now() - 60_000,
      })
      assert.equal(ok1, true)
      // Since deadPid is not alive, another live process immediately reclaims slot 0
      const ok2 = tryClaimLocalSlot(dir, 0, {
        pid: process.pid,
        startTime: null,
        cwd: '/repo/live',
        command: 'live-run',
        priority: 'normal',
        slots: 1,
        acquiredAt: Date.now(),
      })
      assert.equal(ok2, true)
      assert.equal(listLocalHolders(dir)[0]?.command, 'live-run')
      releaseLocalSlot(dir, 0, process.pid)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
