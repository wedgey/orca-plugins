import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { normalizeConfig } from '../src/core/config.ts'
import * as gate from '../src/core/machine-gate.ts'

const config = normalizeConfig({ profile: 'claude-macos' })
const input = { queue: 'tests', cwd: '/tmp', command: 'harmless fixture', priority: 'normal' as const }
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function until(test: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (test()) return
    await pause(25)
  }
  assert.fail('shutdown race fixture did not finish')
}

describe('durable machine shutdown', { skip: process.platform !== 'darwin' }, () => {
  it('closes empty admission durably and requires explicit reopen without replacing the lock inode', () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-shutdown-'))
    try {
      assert.equal(gate.closeMachineGate(root), true)
      const lock = join(root, 'machine-v1', 'transaction.lock')
      const inode = statSync(lock).ino
      assert.throws(() => gate.enqueueMachineTicket(root, config, input), /closed/)
      assert.throws(() => gate.claimMachineTicket(root, config, 'stale-ticket'), /closed/)
      assert.equal(gate.machineGateSnapshot(root, config).shutdown, true)
      assert.equal(gate.reopenMachineGate(root), true)
      assert.equal(statSync(lock).ino, inode)
      const ticket = gate.enqueueMachineTicket(root, config, input)
      assert.equal(gate.closeMachineGate(root), false, 'a live waiting owner prevents uninstall')
      assert.equal(gate.reopenMachineGate(root), false, 'setup cannot discard an active ticket')
      assert.equal(gate.cancelMachineTicket(root, ticket.id).ok, true)
      assert.equal(gate.closeMachineGate(root), true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses closure while a live holder owns admission', () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-shutdown-active-'))
    try {
      const ticket = gate.enqueueMachineTicket(root, config, input)
      const held = gate.claimMachineTicket(root, config, ticket.id)!
      assert.ok(held)
      assert.equal(gate.closeMachineGate(root), false)
      assert.equal(gate.machineGateSnapshot(root, config).shutdown, false)
      assert.equal(gate.finishMachineBranch(root, held.leaseId, held.branchId), true)
      assert.equal(gate.closeMachineGate(root), true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('serializes competing close and enqueue transactions across processes', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-shutdown-race-'))
    const moduleUrl = new URL('../src/core/machine-gate.ts', import.meta.url).href
    try {
      for (let round = 0; round < 6; round++) {
        const state = join(root, String(round))
        mkdirSync(state)
        const start = join(state, 'start')
        const ready = [join(state, 'enqueue-ready'), join(state, 'close-ready')]
        const results = [join(state, 'enqueue-result'), join(state, 'close-result')]
        const commands = [
          `try { gate.enqueueMachineTicket(state, ${JSON.stringify(config)}, ${JSON.stringify(input)}); result={enqueued:true} } catch(error) { result={enqueued:false,error:error.message} }`,
          'result={closed:gate.closeMachineGate(state)}',
        ]
        const children = commands.map((action, i) => spawn(process.execPath, ['--input-type=module', '-e', `
          import * as gate from ${JSON.stringify(moduleUrl)};
          import {existsSync,writeFileSync} from 'node:fs';
          const state=${JSON.stringify(state)};
          writeFileSync(${JSON.stringify(ready[i])},'ready');
          while(!existsSync(${JSON.stringify(start)})) await new Promise(resolve=>setTimeout(resolve,5));
          let result; ${action};
          writeFileSync(${JSON.stringify(results[i])},JSON.stringify(result));
          setInterval(()=>{},1000);
        `], { stdio: 'ignore' }))
        const exits = children.map(child => new Promise(resolve => child.once('exit', resolve)))
        try {
          await until(() => ready.every(existsSync))
          writeFileSync(start, 'go')
          await until(() => results.every(existsSync))
          const enqueued = JSON.parse(readFileSync(results[0]!, 'utf8')) as { enqueued: boolean; error?: string }
          const closed = JSON.parse(readFileSync(results[1]!, 'utf8')) as { closed: boolean }
          assert.notEqual(enqueued.enqueued, closed.closed, 'close and enqueue cannot both win or both fail')
          const snapshot = gate.machineGateSnapshot(state, config)
          assert.equal(snapshot.shutdown, closed.closed)
          assert.equal(snapshot.tickets.length, enqueued.enqueued ? 1 : 0)
          if (!enqueued.enqueued) assert.match(enqueued.error!, /closed/)
        } finally {
          for (const child of children) child.kill('SIGKILL')
          await Promise.all(exits)
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
