import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createQueueBroker } from '../src/core/broker.ts'
import { createBrokerClient, movedBroker } from '../src/core/broker-client.ts'
import { DEFAULT_CONFIG, normalizeConfig } from '../src/core/config.ts'
import type { QueueConfig } from '../src/core/types.ts'

const healthyMachine = { cores: 8, load1: 1.2, memAvailKb: 16 * 1024 * 1024, memTotalKb: 32 * 1024 * 1024 }
const lowRamMachine = { cores: 8, load1: 1.2, memAvailKb: 512 * 1024, memTotalKb: 32 * 1024 * 1024 }

describe('multi-host HTTP coordinator broker', () => {
  it('toggles cleanly between per-host queues and shared cross-host queue', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-broker-'))
    let config: QueueConfig = normalizeConfig({
      hostScope: 'per-host',
      queues: { tests: 1, e2e: 1, default: 1 },
      sshHosts: [{ id: 'ssh:devbox', name: 'devbox', sshTarget: 'devbox', remotePort: 47831, enabled: true }],
    })
    const broker = createQueueBroker({
      getConfig: () => config,
      setConfig: (next) => {
        config = next
      },
      stateDir: join(tmp, 'state'),
      brokerFile: join(tmp, 'broker.json'),
      token: 'test-secret-token',
    })
    try {
      const info = await broker.start()
      const localClient = createBrokerClient({ ...info, hostId: 'local', hostName: 'laptop' })
      const sshClient = createBrokerClient({ ...info, hostId: 'ssh:devbox', hostName: 'devbox' })

      // 1. In per-host mode with 1 slot, local and ssh:devbox BOTH get slot 0 simultaneously
      const rLocal = await localClient.enqueue({
        queue: 'tests',
        priority: 'normal',
        cwd: '/repo',
        command: 'pnpm test',
        pid: 101,
        machine: healthyMachine,
      })
      assert.equal(rLocal.ok && rLocal.data.ok && rLocal.data.state, 'granted')

      const rSsh = await sshClient.enqueue({
        queue: 'tests',
        priority: 'normal',
        cwd: '/srv/repo',
        command: 'pnpm test',
        pid: 202,
        machine: healthyMachine,
      })
      assert.equal(rSsh.ok && rSsh.data.ok && rSsh.data.state, 'granted')

      // Release SSH lease and switch to SHARED mode
      if (rSsh.ok && rSsh.data.ok && rSsh.data.state === 'granted') {
        await sshClient.release({ leaseId: rSsh.data.leaseId })
      }
      broker.setHostScope('shared')

      // 2. Now in shared mode (1 global slot), ssh:devbox MUST wait behind local's active holder!
      const rSshShared = await sshClient.enqueue({
        queue: 'tests',
        priority: 'normal',
        cwd: '/srv/repo',
        command: 'pnpm test',
        pid: 203,
        machine: healthyMachine,
      })
      assert.equal(rSshShared.ok && rSshShared.data.ok && rSshShared.data.state, 'waiting')
      assert.equal(rSshShared.ok && rSshShared.data.ok && rSshShared.data.state === 'waiting' ? rSshShared.data.rank : -1, 0)

      // 3. Toggling back to per-host lets ssh:devbox immediately claim its own slot on next poll!
      broker.setHostScope('per-host')
      if (rSshShared.ok && rSshShared.data.ok && rSshShared.data.state === 'waiting') {
        const promoted = await sshClient.poll(rSshShared.data.ticket, healthyMachine)
        assert.equal(promoted.ok && promoted.data.state, 'granted')
      }

      // Clean up local lease
      if (rLocal.ok && rLocal.data.ok && rLocal.data.state === 'granted') {
        await localClient.release({ leaseId: rLocal.data.leaseId })
      }
    } finally {
      await broker.stop()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('enforces auth, duplicates, memory floor, priority move, remote stop cancellation, and lease TTL', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-broker-features-'))
    let config: QueueConfig = {
      ...DEFAULT_CONFIG,
      hostScope: 'shared',
      queues: { tests: 2, e2e: 1, default: 1 },
      minFreeMb: 4096,
    }
    const broker = createQueueBroker({
      getConfig: () => config,
      setConfig: (next) => {
        config = next
      },
      stateDir: join(tmp, 'state'),
      token: 'secret-2',
      holderTtlMs: 3000,
    })
    try {
      const info = await broker.start()
      // Bad token gets 401
      const bad = createBrokerClient({ ...info, token: 'wrong' })
      const badRes = await bad.health()
      assert.equal(badRes.ok, false)
      if (!badRes.ok) assert.equal(badRes.status, 401)

      const c1 = createBrokerClient({ ...info, hostId: 'local', hostName: 'local' })
      const c2 = createBrokerClient({ ...info, hostId: 'ssh:box', hostName: 'box' })

      // Slot 0 admits even on low RAM
      const e1 = await c1.enqueue({ queue: 'tests', priority: 'normal', cwd: '/a', command: 'run-1', pid: 1, machine: lowRamMachine })
      assert.equal(e1.ok && e1.data.ok && e1.data.state, 'granted')

      // Duplicate on same host + cwd gets 409
      const dup = await c1.enqueue({ queue: 'tests', priority: 'normal', cwd: '/a', command: 'run-1', pid: 2, machine: healthyMachine })
      assert.equal(dup.ok, false)
      if (!dup.ok) assert.equal(dup.status, 409)

      // Slot 1 is vetoed when host reports low RAM (< 4096 MB)
      const lowMemWaiter = await c2.enqueue({ queue: 'tests', priority: 'normal', cwd: '/b', command: 'run-2', pid: 3, machine: lowRamMachine })
      assert.equal(lowMemWaiter.ok && lowMemWaiter.data.ok && lowMemWaiter.data.state, 'waiting')

      // Once RAM recovers, polling grants slot 1
      assert.ok(lowMemWaiter.ok && lowMemWaiter.data.ok && lowMemWaiter.data.state === 'waiting')
      const recovered = await c2.poll(lowMemWaiter.data.ticket, healthyMachine)
      assert.equal(recovered.ok && recovered.data.state, 'granted')

      // Enqueue two more waiters (normal) + one gate waiter, test move
      const wA = await c1.enqueue({ queue: 'tests', priority: 'normal', cwd: '/wA', command: 'wA', pid: 10, machine: healthyMachine })
      const wB = await c2.enqueue({ queue: 'tests', priority: 'normal', cwd: '/wB', command: 'wB', pid: 11, machine: healthyMachine })
      const wG = await c2.enqueue({ queue: 'tests', priority: 'gate', cwd: '/wG', command: 'wG', pid: 12, machine: healthyMachine })
      assert.ok(wA.ok && wA.data.ok && wA.data.state === 'waiting')
      assert.ok(wB.ok && wB.data.ok && wB.data.state === 'waiting')
      assert.ok(wG.ok && wG.data.ok && wG.data.state === 'waiting')

      // A gate run joins ahead of normal runs, and a move can pass any of them
      assert.deepEqual(broker.status().queues[0]!.waiters.map((w) => w.command), ['wG', 'wA', 'wB'])
      const mv = await c1.move(wB.data.ticket, 'top')
      assert.equal(mv.ok && mv.data.ok, true)
      const status = broker.status()
      assert.deepEqual(
        status.queues[0]!.waiters.map((w) => w.command),
        ['wB', 'wG', 'wA'],
      )

      // Remote stop sets cancelRequested on holder heartbeat
      assert.ok(recovered.ok && recovered.data.state === 'granted')
      const stopRes = broker.stopHolder({ hostId: 'ssh:box', queue: 'tests', slot: recovered.data.slot, expectedPid: 3, expectedCommand: 'run-2' })
      assert.equal(stopRes.ok, true)
      const hb = await c2.heartbeat({ leaseId: recovered.data.leaseId })
      assert.equal(hb.ok && hb.data.cancelRequested, true)

      // Foreground decide denies while shared queue is full
      const dec = broker.decide({ command: 'pnpm test', background: false, cwd: '/new', hostId: 'local' })
      assert.ok(dec.deny && dec.deny.includes('is full'))

      // Wait past holderTtlMs -> expired leases are reaped automatically
      await new Promise((r) => setTimeout(r, 3100))
      assert.equal(broker.status().queues.reduce((n, q) => n + q.holders.length, 0), 0)
    } finally {
      await broker.stop()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('pools members of the same host group together while isolating other groups and ungrouped hosts, and routes dynamic lanes', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-broker-groups-'))
    let config: QueueConfig = {
      ...DEFAULT_CONFIG,
      hostScope: 'grouped',
      lanes: [
        { id: 'tests', slots: 2, commands: ['pnpm verify'], builtin: 'tests' },
        { id: 'e2e', slots: 1, commands: [], builtin: 'e2e' },
        { id: 'db-migrate', slots: 1, commands: ['pnpm db:migrate', 'supabase db reset'] },
      ],
      lightCommands: ['pnpm build:docs'],
      queues: { tests: 2, e2e: 1, 'db-migrate': 1, default: 1 },
      hostGroups: [
        { id: 'staging-db', name: 'Staging DB', hostIds: ['local', 'ssh:box-a'], slots: { 'db-migrate': 1 } },
      ],
      sshHosts: [
        { id: 'ssh:box-a', name: 'box-a', sshTarget: 'box-a', remotePort: 47831, enabled: true },
        { id: 'ssh:box-b', name: 'box-b', sshTarget: 'box-b', remotePort: 47832, enabled: true },
      ],
    }
    const broker = createQueueBroker({
      getConfig: () => config,
      setConfig: (next) => {
        config = next
      },
      stateDir: join(tmp, 'state'),
      launcherPath: () => '/Users/local/.agents/bin/command-queue',
      token: 'group-token',
    })
    try {
      const info = await broker.start()
      const localC = createBrokerClient({ ...info, hostId: 'local', hostName: 'laptop' })
      const boxAC = createBrokerClient({ ...info, hostId: 'ssh:box-a', hostName: 'box-a' })
      const boxBC = createBrokerClient({ ...info, hostId: 'ssh:box-b', hostName: 'box-b' })

      // Dynamic lane routing via broker.decide works on BOTH local and SSH hosts
      const d1 = broker.decide({ command: 'pnpm db:migrate', background: true, cwd: '/srv/app', hostId: 'ssh:box-a' })
      assert.match(d1.command ?? '', /--queue=db-migrate/)
      const dRemote = await boxAC.decide({
        command: 'pnpm db:migrate',
        background: true,
        cwd: '/srv/app',
        launcher: '/home/node/.agents/bin/command-queue',
      })
      assert.equal(dRemote.ok, true)
      assert.ok(dRemote.ok && dRemote.data.command?.startsWith('/home/node/.agents/bin/command-queue '))
      const d2 = broker.decide({ command: 'pnpm verify --all', background: true, cwd: '/srv/app', hostId: 'ssh:box-b' })
      assert.match(d2.command ?? '', /--queue=tests/)
      const dLight = broker.decide({ command: 'pnpm build:docs', background: false, cwd: '/srv/app', hostId: 'local' })
      assert.equal(dLight.pass, true)

      // local and ssh:box-a are in group "Staging DB" (1 slot for db-migrate):
      // local claims slot 0 -> ssh:box-a MUST wait behind local!
      const gLocal = await localC.enqueue({
        queue: 'db-migrate',
        priority: 'normal',
        cwd: '/app',
        command: 'pnpm db:migrate',
        pid: 10,
        machine: healthyMachine,
      })
      assert.equal(gLocal.ok && gLocal.data.ok && gLocal.data.state, 'granted')

      const gBoxA = await boxAC.enqueue({
        queue: 'db-migrate',
        priority: 'normal',
        cwd: '/srv/app',
        command: 'pnpm db:migrate',
        pid: 11,
        machine: healthyMachine,
      })
      assert.equal(gBoxA.ok && gBoxA.data.ok && gBoxA.data.state, 'waiting')

      // ssh:box-b is NOT in "Staging DB": it runs independently and gets its own slot 0 immediately!
      const gBoxB = await boxBC.enqueue({
        queue: 'db-migrate',
        priority: 'normal',
        cwd: '/srv/app',
        command: 'pnpm db:migrate',
        pid: 12,
        machine: healthyMachine,
      })
      assert.equal(gBoxB.ok && gBoxB.data.ok && gBoxB.data.state, 'granted')

      const snap = broker.status()
      const groupBucket = snap.queues.find((q) => q.bucket === 'group:staging-db:db-migrate')
      const soloBucket = snap.queues.find((q) => q.bucket === 'ssh:box-b:db-migrate')
      assert.equal(groupBucket?.poolKind, 'group')
      assert.equal(groupBucket?.poolName, 'Staging DB')
      assert.equal(groupBucket?.holders.length, 1)
      assert.equal(groupBucket?.waiters.length, 1)
      assert.equal(soloBucket?.poolKind, 'host')
      assert.equal(soloBucket?.holders.length, 1)
    } finally {
      await broker.stop()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('reuses persisted broker token from broker.json across broker restarts', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-broker-token-'))
    const brokerFile = join(tmp, 'broker.json')
    const cfg = normalizeConfig({})
    const b1 = createQueueBroker({
      getConfig: () => cfg,
      stateDir: join(tmp, 'state'),
      brokerFile,
      preferredPort: 0,
    })
    try {
      const info1 = await b1.start()
      assert.ok(info1.token.length >= 32)
      await b1.stop()

      const b2 = createQueueBroker({
        getConfig: () => cfg,
        stateDir: join(tmp, 'state'),
        brokerFile,
        preferredPort: 0,
      })
      try {
        const info2 = await b2.start()
        assert.equal(info2.token, info1.token)
      } finally {
        await b2.stop()
      }
    } finally {
      await b1.stop()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('leaves the address of another computer in place while that computer answers', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-broker-taken-'))
    const brokerFile = join(tmp, 'broker.json')
    const make = (name: string, file?: string) =>
      createQueueBroker({ getConfig: () => normalizeConfig({}), stateDir: join(tmp, name), brokerFile: file, preferredPort: 0 })
    const far = make('far')
    const near = [make('near', brokerFile), make('near', brokerFile)]
    const written = () => JSON.parse(readFileSync(brokerFile, 'utf8')) as { url: string; hostId: string }
    try {
      const { url, token } = await far.start()
      writeFileSync(brokerFile, JSON.stringify({ url, token, hostId: 'ssh:box', hostName: 'box' }))
      await near[0]!.start()
      assert.deepEqual([written().url, written().hostId], [url, 'ssh:box'])
      await far.stop()
      const own = await near[1]!.start()
      assert.deepEqual([written().url, written().hostId], [own.url, 'local'])
    } finally {
      for (const b of [far, ...near]) await b.stop()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('repeats a lost answer: the same slot for a granted ticket, and "cancelled" for a removed one', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-broker-lost-'))
    const broker = createQueueBroker({ getConfig: () => normalizeConfig({ queues: { tests: 1 } }), stateDir: tmp, token: 'lost-token', preferredPort: 0 })
    try {
      const client = createBrokerClient({ ...(await broker.start()), hostId: 'ssh:box', hostName: 'box' })
      const join_ = async (name: string) => {
        const res = await client.enqueue({ queue: 'tests', priority: 'normal', cwd: `/${name}`, command: name, pid: 1, machine: healthyMachine })
        assert.ok(res.ok && res.data.ok)
        return res.data
      }
      const poll = async (ticket: string) => {
        const res = await client.poll(ticket, healthyMachine)
        assert.ok(res.ok)
        return res.data
      }
      const first = await join_('a')
      const second = await join_('b')
      const third = await join_('c')
      assert.ok(first.state === 'granted' && second.state === 'waiting' && third.state === 'waiting')
      await client.release({ leaseId: first.leaseId })
      const granted = await poll(second.ticket)
      assert.equal(granted.state, 'granted')
      assert.deepEqual(await poll(second.ticket), granted)

      broker.cancelWaiter(third.ticket)
      assert.equal((await poll(third.ticket)).state, 'cancelled')
      assert.equal((await poll(third.ticket)).state, 'cancelled')

      // A command that ends before it reads the grant knows only its ticket
      await client.release({ ticket: second.ticket })
      assert.equal(broker.status().queues.flatMap((q) => q.holders).length, 0)
    } finally {
      await broker.stop()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('takes over a slot that the old broker grants while the new one waits for the port', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-broker-handover-'))
    const make = (preferredPort: number) =>
      createQueueBroker({ getConfig: () => normalizeConfig({}), stateDir: tmp, token: 'handover-token', preferredPort })
    const old = make(0)
    let next = old
    try {
      const info = await old.start()
      const client = createBrokerClient(info)
      next = make(Number(new URL(info.url).port))
      const started = next.start()
      const res = await client.enqueue({ queue: 'tests', priority: 'normal', cwd: '/a', command: 'a', pid: 1, machine: healthyMachine })
      assert.ok(res.ok && res.data.ok && res.data.state === 'granted')
      await old.stop()
      await started
      assert.deepEqual(next.status().queues.flatMap((q) => q.holders.map((h) => h.command)), ['a'])
    } finally {
      await old.stop()
      await next.stop()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('follows broker.json only to the same broker, not to another one that reuses the token', () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-moved-'))
    const file = join(tmp, 'broker.json')
    const info = { url: 'http://127.0.0.1:1', token: 't', hostId: 'ssh:box', hostName: 'box', updatedAt: 1 }
    const read = (change: object) => {
      writeFileSync(file, JSON.stringify({ ...info, url: 'http://127.0.0.1:2/', ...change }))
      return movedBroker(info, file)?.url ?? null
    }
    try {
      assert.equal(movedBroker(info, file), null)
      assert.equal(read({}), 'http://127.0.0.1:2')
      assert.equal(read({ url: info.url }), null)
      assert.equal(read({ token: 'other' }), null)
      assert.equal(read({ hostId: 'local' }), null)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
