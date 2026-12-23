import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { summarizeCapacity } from '../src/core/capacity.ts'
import { normalizeConfig } from '../src/core/config.ts'
import { parseMacSwap, PROC_ENV, readMeminfo } from '../src/core/system.ts'
import type { FullStatusSnapshot, HostSnapshot, MachineMetrics, QueueGroupSnapshot } from '../src/core/types.ts'

const NOW = 1_000_000_000
const GB = 1024 * 1024
const machine = (cores: number, cpuPct: number | null, usedGb: number, totalGb: number): MachineMetrics => ({
  cores, cpuPct, load1: 2, memAvailKb: (totalGb - usedGb) * GB, memTotalKb: totalGb * GB,
})
const host = (hostId: string, m: MachineMetrics | null, extra: Partial<HostSnapshot> = {}): HostSnapshot => ({
  hostId, hostName: hostId, platform: 'linux', kind: hostId === 'local' ? 'local' : 'ssh', connected: true, lastSeenAt: NOW, machine: m, ...extra,
})
const bucket = (queue: string, slots: number, busy: number, waiting = 0): QueueGroupSnapshot => ({
  bucket: `all:${queue}`, queue, poolKind: 'all', poolId: 'all', poolName: 'all hosts', hostId: null, hostName: null, slots, slotsSource: 'config',
  holders: Array(busy).fill({}), waiters: Array(waiting).fill({}),
})
const status = (hosts: HostSnapshot[], queues: QueueGroupSnapshot[] = []): FullStatusSnapshot => ({
  protocol: 1, hostScope: 'shared', updatedAt: NOW, brokerUrl: null, machine: hosts[0]!.machine!, hosts, queues,
})
const config = normalizeConfig({ queues: { tests: 3, e2e: 1 } })

describe('summarizeCapacity', () => {
  it('relates CPU and memory use to the totals, with the fullest host first', () => {
    const { hosts } = summarizeCapacity(
      status([host('ssh:a', machine(32, 57, 87, 128)), host('local', machine(12, 62, 23, 32)), host('ssh:b', machine(8, 64, 10, 16))]),
      config,
    )
    assert.deepEqual(hosts.map((h) => h.hostId), ['local', 'ssh:a', 'ssh:b'])
    assert.equal(hosts[0]!.coresUsed, 7.44)
    assert.equal(hosts[0]!.cores, 12)
    assert.equal(hosts[0]!.memPct, 72)
    assert.equal(hosts[0]!.memUsedKb, 23 * GB)
    assert.equal(hosts[0]!.lowMemory, false)
  })

  it('reports swap in use, and leaves it out for a host that has none or did not report it', () => {
    const swap = (total?: number, free?: number) => ({ ...machine(8, 10, 4, 16), swapTotalKb: total, swapFreeKb: free })
    const { hosts } = summarizeCapacity(
      status([host('local', swap(8 * GB, 5 * GB)), host('ssh:none', swap(0, 0)), host('ssh:old-cli', swap())]),
      config,
    )
    const by = Object.fromEntries(hosts.map((h) => [h.hostId, [h.swapUsedKb, h.swapTotalKb, h.swapPct]]))
    assert.deepEqual(by, { local: [3 * GB, 8 * GB, 38], 'ssh:none': [null, null, null], 'ssh:old-cli': [null, null, null] })
  })

  it('puts a host that is short of memory first, even when another host is busier', () => {
    const { hosts } = summarizeCapacity(status([host('local', machine(12, 95, 23, 32)), host('ssh:b', machine(8, 10, 13, 16))]), config)
    assert.equal(hosts[0]!.hostId, 'ssh:b')
    assert.equal(hosts[0]!.lowMemory, true)
    const off = summarizeCapacity(status([host('ssh:b', machine(8, 10, 13, 16))]), { ...config, minFreeMb: 0 })
    assert.equal(off.hosts[0]!.lowMemory, false)
  })

  it('never calls an old reading the fullest, and marks its age', () => {
    const { hosts } = summarizeCapacity(
      status([host('ssh:old', machine(8, 99, 15, 16), { lastSeenAt: NOW - 61_000 }), host('ssh:recent', machine(8, 50, 1, 16), { lastSeenAt: NOW - 59_000 }), host('local', machine(12, 10, 4, 32))]),
      config,
    )
    assert.deepEqual(hosts.map((h) => [h.hostId, h.staleSince]), [['ssh:recent', null], ['local', null], ['ssh:old', NOW - 61_000]])
  })

  it('names the hosts in use that sent no reading, but not the ones that are off', () => {
    const ssh = (id: string, enabled: boolean) => ({ id, name: id, sshTarget: id, remotePort: 0, enabled })
    const { unread } = summarizeCapacity(
      status([host('local', machine(12, 10, 4, 32)), host('ssh:on', null), host('ssh:off', null)]),
      { ...config, sshHosts: [ssh('ssh:on', true), ssh('ssh:off', false)] },
    )
    assert.deepEqual(unread.map((h) => h.hostId), ['ssh:on'])
  })

  it('leaves out hosts with no reading and copes with missing CPU and memory totals', () => {
    const { hosts } = summarizeCapacity(
      status([host('local', { cores: 8, load1: 12, memAvailKb: null, memTotalKb: null }), host('ssh:none', null)]),
      config,
    )
    assert.equal(hosts.length, 1)
    assert.equal(hosts[0]!.cpuPct, 100)
    assert.equal(hosts[0]!.coresUsed, 8)
    assert.equal(hosts[0]!.memPct, null)
  })

  it('counts slots of busy and idle lanes, and never shows more busy than total', () => {
    const base = [host('local', machine(8, 1, 1, 16))]
    assert.deepEqual(
      (({ slotsBusy, slotsTotal, waiting }) => ({ slotsBusy, slotsTotal, waiting }))(summarizeCapacity(status(base, [bucket('tests', 3, 2, 1)]), config)),
      { slotsBusy: 2, slotsTotal: 4, waiting: 1 },
    )
    const perHost = summarizeCapacity(status(base, [bucket('tests', 3, 3), { ...bucket('tests', 3, 3), bucket: 'ssh:a:tests' }]), config)
    assert.equal(perHost.slotsTotal, 7)
    assert.equal(summarizeCapacity(status(base, [bucket('tests', 1, 9)]), config).slotsTotal, 9)
  })
})

describe('swap readings', () => {
  it('reads swap from /proc/meminfo on Linux and from sysctl output on macOS', () => {
    const dir = mkdtempSync(join(os.tmpdir(), 'cq-meminfo-'))
    try {
      writeFileSync(join(dir, 'meminfo'), 'MemTotal: 100 kB\nMemAvailable: 40 kB\nSwapCached: 1 kB\nSwapTotal: 50 kB\nSwapFree: 20 kB\n')
      assert.deepEqual(readMeminfo({ [PROC_ENV]: dir }, 'linux'), { memTotalKb: 100, memAvailKb: 40, swapTotalKb: 50, swapFreeKb: 20 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    assert.deepEqual(parseMacSwap('total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)'), {
      swapTotalKb: 2048 * 1024,
      swapFreeKb: 1023.5 * 1024,
    })
    assert.deepEqual(parseMacSwap('nonsense'), { swapTotalKb: null, swapFreeKb: null })
  })
})
