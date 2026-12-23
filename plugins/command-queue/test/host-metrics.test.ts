import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createBrokerClient } from '../src/core/broker-client.ts'
import { createQueueBroker } from '../src/core/broker.ts'
import { normalizeConfig } from '../src/core/config.ts'
import { createHostMetricsReader, hostsToRead } from '../src/core/host-metrics.ts'

const BUNDLE = join(import.meta.dirname, '..', 'dist', 'cli.mjs')
const box = { id: 'ssh:box', name: 'box', sshTarget: 'box', remotePort: 0, enabled: true }

describe('SSH host readings', () => {
  let tmp = ''
  const prevPath = process.env.PATH
  beforeEach(() => {
    tmp = mkdtempSync(join(os.tmpdir(), 'cq-host-metrics-'))
    process.env.PATH = `${tmp}${delimiter}${prevPath}`
  })
  afterEach(() => {
    process.env.PATH = prevPath
    rmSync(tmp, { recursive: true, force: true })
  })
  const fakeSsh = (body: string) => {
    writeFileSync(join(tmp, 'ssh'), `#!/bin/sh\n${body}\n`)
    chmodSync(join(tmp, 'ssh'), 0o755)
  }

  it('reads a host with the CLI bundle on standard input, and forgets a host that is no longer wanted', async () => {
    // Runs the remote command here, after a login banner.
    fakeSsh('echo "Welcome to box"; while [ "$1" != node ]; do shift; done; exec "$@"')
    let onReading = () => {}
    const first = new Promise<void>((resolve) => (onReading = resolve))
    const reader = createHostMetricsReader(BUNDLE, () => onReading())
    try {
      reader.sync([box])
      reader.sync([box])
      await first
      const { machine } = reader.reading('ssh:box')!
      assert.equal(machine.cores, os.availableParallelism())
      assert.equal(typeof machine.cpuPct, 'number')
      assert.ok('swapTotalKb' in machine)
      reader.sync([])
      assert.equal(reader.reading('ssh:box'), null)
    } finally {
      reader.stopAll()
    }
  })

  it('reads only set-up hosts that Orca or a tunnel uses now', () => {
    const host = (id: string, change = {}) => ({ ...box, id, remoteSetupAt: 1, ...change })
    const hosts = [
      host('ssh:tunnel'), host('ssh:orca'), host('ssh:stopped'), host('ssh:off', { enabled: false }), host('ssh:new', { remoteSetupAt: undefined }),
    ]
    const used = new Set(['local', 'ssh:orca', 'ssh:off', 'ssh:new'])
    assert.deepEqual(hostsToRead(hosts, (id) => id === 'ssh:tunnel', used).map((h) => h.id), ['ssh:tunnel', 'ssh:orca'])
  })

  it('does not connect again at once after a failure', async () => {
    const log = join(tmp, 'calls')
    fakeSsh(`echo x >> "${log}"; exit 255`)
    const reader = createHostMetricsReader(BUNDLE, () => undefined)
    try {
      for (let i = 0; i < 5; i++) {
        reader.sync([box])
        await sleep(60)
      }
      assert.equal(readFileSync(log, 'utf8'), 'x\n')
    } finally {
      reader.stopAll()
    }
  })

  it('starts no ssh when the CLI bundle is missing', async () => {
    const log = join(tmp, 'calls')
    fakeSsh(`echo x >> "${log}"; exec sleep 5`)
    const reader = createHostMetricsReader(join(tmp, 'missing.mjs'), () => undefined)
    try {
      reader.sync([box])
      assert.equal(reader.due([box]), false)
      await sleep(200)
      assert.equal(existsSync(log), false)
    } finally {
      reader.stopAll()
    }
  })

  it('keeps only the numbers it knows, joins split lines, and follows a changed target', async () => {
    fakeSsh(`echo '{"cores":"8"}'; printf '{"cores":8,"cpuPct":"x",'; sleep 0.1; echo '"load1":2,"memTotalKb":9,"extra":{"a":1}}'; exec sleep 5`)
    let onReading = () => {}
    const reader = createHostMetricsReader(BUNDLE, () => onReading())
    try {
      const first = new Promise<void>((resolve) => (onReading = resolve))
      reader.sync([box])
      await first
      assert.deepEqual(reader.reading('ssh:box')!.machine, {
        cores: 8, cpuPct: null, load1: 2, memAvailKb: null, memTotalKb: 9, swapTotalKb: null, swapFreeKb: null,
      })
      assert.equal(reader.due([box]), false)
      reader.sync([{ ...box, sshTarget: 'other' }])
      assert.equal(reader.reading('ssh:box'), null)
    } finally {
      reader.stopAll()
    }
  })

  it('keeps the swap reading when an older CLI on the same host reports without swap', async () => {
    const machine = { cores: 8, cpuPct: 10, load1: 1, memAvailKb: 100, memTotalKb: 200, swapTotalKb: 50, swapFreeKb: 20 }
    let external = { machine, lastSeenAt: Date.now() - 5000 }
    const broker = createQueueBroker({
      getConfig: () => normalizeConfig({ hostScope: 'shared' }),
      stateDir: join(tmp, 'state'),
      token: 'metrics-token',
      getExternalHosts: () => [{ hostId: 'ssh:box', hostName: 'box', platform: 'linux', kind: 'ssh', connected: false, ...external }],
    })
    try {
      const info = await broker.start()
      const seen = () => broker.status().hosts.find((h) => h.hostId === 'ssh:box')!
      assert.equal(seen().connected, false)
      const client = createBrokerClient({ ...info, hostId: 'ssh:box', hostName: 'box' })
      const { swapTotalKb: _t, swapFreeKb: _f, ...oldCli } = { ...machine, cpuPct: 90 }
      await client.enqueue({ queue: 'tests', priority: 'normal', cwd: '/a', command: 'run a', pid: 1, machine: oldCli })
      assert.deepEqual([seen().machine?.cpuPct, seen().machine?.swapTotalKb], [90, 50])
      external = { machine: { ...machine, cpuPct: 30 }, lastSeenAt: Date.now() + 1000 }
      assert.equal(seen().machine?.cpuPct, 30)
      assert.equal(seen().lastSeenAt, external.lastSeenAt)
    } finally {
      await broker.stop()
    }
  })

  it('does not call a host connected because its reading is new', async () => {
    const at = Date.now()
    const broker = createQueueBroker({
      getConfig: () => normalizeConfig({}),
      stateDir: join(tmp, 'state'),
      token: 'metrics-token',
      getExternalHosts: () => [
        { hostId: 'ssh:box', hostName: 'box', platform: 'linux', kind: 'ssh', connected: false, lastSeenAt: Date.now(), machine: { cores: 8, load1: 1, memAvailKb: 1, memTotalKb: 2 } },
      ],
    })
    try {
      const client = createBrokerClient({ ...(await broker.start()), hostId: 'ssh:box', hostName: 'box' })
      await client.enqueue({ queue: 'tests', priority: 'normal', cwd: '/a', command: 'run a', pid: 1, machine: { cores: 8, load1: 1, memAvailKb: 1, memTotalKb: 2 } })
      const connected = () => broker.status().hosts.find((h) => h.hostId === 'ssh:box')!.connected
      assert.equal(connected(), true)
      mock.timers.enable({ apis: ['Date'], now: at + 120_000 })
      assert.equal(connected(), false)
    } finally {
      mock.timers.reset()
      await broker.stop()
    }
  })
})
