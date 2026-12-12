import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createQueueBroker } from '../src/core/broker.ts'
import { createBrokerClient } from '../src/core/broker-client.ts'
import { normalizeConfig } from '../src/core/config.ts'
import { claimMachineTicket, enqueueMachineTicket } from '../src/core/machine-gate.ts'

describe('machine gate broker observation', { skip: process.platform !== 'darwin' }, () => {
  it('shows durable offline leases across broker restarts without granting a second local budget', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'cq-machine-broker-'))
    const config = normalizeConfig({ profile: 'claude-macos' })
    const machineStateDir = join(root, 'machine')
    const options = { getConfig: () => config, stateDir: join(root, 'legacy'), machineStateDir, preferredPort: 0 }
    let broker = createQueueBroker(options)
    try {
      const ticket = enqueueMachineTicket(machineStateDir, config, { queue: 'tests', cwd: root, command: 'offline-work', priority: 'normal' })
      const lease = claimMachineTicket(machineStateDir, config, ticket.id)
      assert.ok(lease)
      let info = await broker.start()
      assert.equal(broker.status().queues.flatMap(q => q.holders).length, 1)
      await broker.stop()
      broker = createQueueBroker(options)
      info = await broker.start()
      const holder = broker.status().queues.flatMap(q => q.holders)[0]
      assert.equal(holder?.command, 'offline-work')
      assert.equal(holder?.id, lease.leaseId)
      const client = createBrokerClient(info)
      const requested = await client.enqueue({ queue: 'tests', cwd: root, command: 'second-budget', priority: 'normal', pid: process.pid, slots: 99,
        machine: { cores: 4, load1: 0, memAvailKb: 8 * 1024 * 1024, memTotalKb: 16 * 1024 * 1024 },
      })
      assert.equal(requested.ok, false, 'local profile must use the durable runner, not allocate in-memory HTTP leases')
    } finally {
      await broker.stop()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
