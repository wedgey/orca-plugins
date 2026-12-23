import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, it } from 'node:test'
import { createQueueBroker, type QueueBroker } from '../src/core/broker.ts'
import { createBrokerClient } from '../src/core/broker-client.ts'
import { normalizeConfig } from '../src/core/config.ts'
import type { QueueConfig } from '../src/core/types.ts'

const machine = { cores: 8, load1: 1, memAvailKb: 16 * 1024 * 1024, memTotalKb: 32 * 1024 * 1024 }

/** One lane with one busy slot; every cwd `/x` is the workspace `ws-x`. */
async function withLane(
  fn: (t: {
    broker: QueueBroker
    line: (hostId?: string) => string[]
    prioritize: (...ids: string[]) => void
    wait: (name: string, priority?: 'gate' | 'normal') => Promise<string>
    waitOn: (hostId: string, name: string) => Promise<void>
    poll: (ticket: string) => Promise<string>
    freeSlot: () => Promise<void>
  }) => Promise<void>,
  hostScope: 'shared' | 'per-host' = 'shared',
  waiterTtlMs?: number,
): Promise<void> {
  const tmp = mkdtempSync(join(os.tmpdir(), 'cq-priority-'))
  let config: QueueConfig = normalizeConfig({ hostScope, queues: { tests: 1 } })
  const broker = createQueueBroker({
    getConfig: () => config,
    stateDir: join(tmp, 'state'),
    token: 'priority-token',
    waiterTtlMs,
    // Orca does not list the workspace `unlisted`, so only the CLI knows its id.
    resolveWorkspace: (_host, cwd) => ({
      workspaceId: cwd === '/unlisted' ? null : `ws-${cwd?.slice(1)}`,
      workspaceName: cwd?.slice(1) ?? null,
      branch: null,
    }),
  })
  try {
    const info = await broker.start()
    const client = createBrokerClient({ ...info, hostId: 'local', hostName: 'laptop' })
    let pid = 0
    const enqueue = async (name: string, priority: 'gate' | 'normal', on = client) => {
      const res = await on.enqueue({ queue: 'tests', priority, cwd: `/${name}`, workspaceId: `ws-${name}`, command: `run ${name}`, pid: ++pid, machine })
      assert.ok(res.ok && res.data.ok)
      return res.data
    }
    const first = await enqueue('running', 'normal')
    assert.ok(first.state === 'granted')
    await fn({
      broker,
      line: (hostId) =>
        broker.status().queues.find((q) => !hostId || q.hostId === hostId)!.waiters.map((w) => w.workspaceName!),
      prioritize: (...ids) => {
        config = normalizeConfig({ ...config, priorityWorkspaces: ids.map((id) => ({ id, name: id })) })
      },
      wait: async (name, priority = 'normal') => {
        const res = await enqueue(name, priority)
        assert.ok(res.state === 'waiting')
        return res.ticket
      },
      waitOn: async (hostId, name) => {
        await enqueue(name, 'normal', createBrokerClient({ ...info, hostId, hostName: hostId }))
      },
      poll: async (ticket) => {
        const res = await client.poll(ticket, machine)
        assert.ok(res.ok)
        return res.data.state
      },
      freeSlot: async () => {
        await client.release({ leaseId: first.leaseId })
      },
    })
  } finally {
    await broker.stop()
    rmSync(tmp, { recursive: true, force: true })
  }
}

describe('workspace priority', () => {
  it('puts a new prioritized task below the prioritized tasks that wait, and above all others', async () => {
    await withLane(async ({ broker, line, prioritize, wait }) => {
      prioritize('ws-p1', 'ws-p2', 'ws-p3')
      await wait('a')
      await wait('p2')
      await wait('b')
      await wait('p1')
      assert.deepEqual(line(), ['p2', 'p1', 'a', 'b'])
      await wait('p3')
      await wait('c')
      assert.deepEqual(line(), ['p2', 'p1', 'p3', 'a', 'b', 'c'])
      assert.deepEqual(broker.status().queues[0]!.waiters.map((w) => [w.rank, w.prioritized, w.workspaceId]).slice(2, 4), [
        [2, true, 'ws-p3'],
        [3, false, 'ws-a'],
      ])
    })
  })

  it('keeps gate runs ahead of normal runs inside their own group only', async () => {
    await withLane(async ({ line, prioritize, wait }) => {
      prioritize('ws-p', 'ws-pgate')
      await wait('a')
      await wait('gate', 'gate')
      await wait('p')
      await wait('pgate', 'gate')
      assert.deepEqual(line(), ['pgate', 'p', 'gate', 'a'])
    })
  })

  it('does not move tasks that already wait when a workspace gets or loses priority', async () => {
    await withLane(async ({ line, prioritize, wait }) => {
      await wait('a')
      await wait('late')
      prioritize('ws-late', 'ws-p')
      assert.deepEqual(line(), ['a', 'late'])
      await wait('p')
      assert.deepEqual(line(), ['p', 'a', 'late'])
      prioritize()
      assert.deepEqual(line(), ['p', 'a', 'late'])
    })
  })

  it('gives the free slot to a prioritized task that arrived last, and never stops the running one', async () => {
    await withLane(async ({ broker, prioritize, wait, poll, freeSlot }) => {
      prioritize('ws-late')
      const early = await wait('early')
      const late = await wait('late')
      assert.equal(await poll(late), 'waiting')
      assert.equal(broker.status().queues[0]!.holders[0]!.workspaceName, 'running')
      await freeSlot()
      assert.equal(await poll(early), 'waiting')
      assert.equal(await poll(late), 'granted')
    })
  })

  it('lets the arrows pass any task, and new tasks do not undo that', async () => {
    await withLane(async ({ broker, line, prioritize, wait }) => {
      prioritize('ws-p1', 'ws-p2')
      const p1 = await wait('p1')
      const a = await wait('a')
      await wait('gate', 'gate')
      assert.deepEqual(line(), ['p1', 'gate', 'a'])
      assert.equal(broker.moveWaiter(p1, 'up').note, 'already at the top')
      assert.equal(broker.moveWaiter(a, 'down').note, 'already at the bottom')
      assert.equal(broker.moveWaiter(a, 'up').ok, true)
      assert.deepEqual(line(), ['p1', 'a', 'gate'])
      assert.equal(broker.moveWaiter(p1, 'down').ok, true)
      assert.deepEqual(line(), ['a', 'p1', 'gate'])
      assert.equal(broker.moveWaiter(p1, 'down').ok, true)
      assert.deepEqual(line(), ['a', 'gate', 'p1'])
      assert.equal(broker.moveWaiter(p1, 'top').ok, true)
      assert.equal(broker.moveWaiter(a, 'top').ok, true)
      assert.deepEqual(line(), ['a', 'p1', 'gate'])
      await wait('p2')
      assert.deepEqual(line(), ['a', 'p1', 'p2', 'gate'])
    })
  })

  it('keeps priority for a workspace that Orca does not list now', async () => {
    await withLane(async ({ line, prioritize, wait }) => {
      prioritize('ws-unlisted')
      await wait('a')
      await wait('unlisted')
      assert.deepEqual(line(), ['unlisted', 'a'])
    })
  })

  it('drops a task whose command no longer polls', async () => {
    await withLane(async ({ line, wait }) => {
      await wait('a')
      assert.deepEqual(line(), ['a'])
      await sleep(400)
      assert.deepEqual(line(), [])
    }, 'shared', 300)
  })

  it('orders each host on its own when hosts do not share a queue', async () => {
    await withLane(async ({ line, prioritize, waitOn }) => {
      prioritize('ws-p')
      await waitOn('ssh:box', 'first')
      await waitOn('ssh:box', 'b')
      await waitOn('local', 'a')
      await waitOn('ssh:box', 'p')
      await waitOn('local', 'p')
      assert.deepEqual(line('local'), ['p', 'a'])
      assert.deepEqual(line('ssh:box'), ['p', 'b'])
    }, 'per-host')
  })
})

describe('removing a waiting task', () => {
  it('takes it out of the line at once, and tells the command that waits', async () => {
    await withLane(async ({ broker, line, wait, poll, freeSlot }) => {
      const a = await wait('a')
      const b = await wait('b')
      assert.equal(broker.cancelWaiter(a).ok, true)
      assert.deepEqual(line(), ['b'])
      await freeSlot()
      assert.equal(await poll(b), 'granted')
      assert.equal(await poll(a), 'cancelled')
      assert.match(broker.cancelWaiter(b).reason ?? '', /no longer waits/)
      assert.match(broker.cancelWaiter(a).reason ?? '', /no longer waits/)
    })
  })
})

describe('priorityWorkspaces config', () => {
  it('defaults to empty and drops duplicates and values without an id', () => {
    assert.deepEqual(normalizeConfig({}).priorityWorkspaces, [])
    assert.deepEqual(
      normalizeConfig({ priorityWorkspaces: [{ id: ' b ', name: 'Beta' }, { id: 'a' }, { id: 'b', name: 'x' }, { id: '' }, 3, null] }).priorityWorkspaces,
      [{ id: 'b', name: 'Beta' }, { id: 'a', name: 'a' }],
    )
    assert.deepEqual(normalizeConfig({ priorityWorkspaces: 'a' }).priorityWorkspaces, [])
  })
})
