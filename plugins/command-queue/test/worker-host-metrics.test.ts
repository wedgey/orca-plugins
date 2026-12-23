import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { OrcaWorkerApi } from 'orca/worker'
import { createBrokerClient } from '../src/core/broker-client.ts'
import { pidAlive, readMachineMetrics } from '../src/core/system.ts'
import type { PanelStatePayload } from '../src/protocol.ts'
import activate, { deactivate } from '../src/worker/main.ts'

const ENV_KEYS = ['HOME', 'COMMAND_QUEUE_HOME', 'COMMAND_QUEUE_DIR', 'ORCA_CMD', 'PATH'] as const

describe('SSH host readings in the worker', () => {
  let tmp: string
  let prevEnv: Record<string, string | undefined>
  let rpc: Map<string, (input: unknown, ctx: unknown) => unknown>
  const pidFile = () => join(tmp, 'ssh.pid')

  const orcaSays = (connected: boolean) => {
    const file = join(tmp, 'bin', 'orca')
    writeFileSync(file, `#!/bin/sh\necho '${JSON.stringify({ result: { hosts: [{ kind: 'ssh', id: 'pod', name: 'pod', connected }] } })}'\n`)
    chmodSync(file, 0o755)
  }
  const pod = async () =>
    ((await rpc.get('state.get')!(undefined, {})) as PanelStatePayload).capacity.hosts.find((h) => h.hostId === 'ssh:pod')

  const start = async () => {
    const disposable = { dispose() {} }
    const on = { on: () => disposable }
    await activate({
      api: { major: 1, minor: 4 },
      commands: { register: () => disposable },
      events: on,
      hooks: on,
      host: {
        has: (method: string) => method === 'workspace.list',
        // Orca names a paired server, not our SSH host.
        call: async (method: string) =>
          method === 'workspace.list'
            ? { workspaces: [{ id: 'far::/srv/api', name: 'api', path: '/srv/api', branch: 'main', hostId: 'runtime:far' }] }
            : {},
      },
      panels: { handle: (name: string, fn: (input: unknown, ctx: unknown) => unknown) => (rpc.set(name, fn), disposable), post() {} },
      storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [], onDidChange: () => disposable },
      settings: { get: async () => ({}), set: async () => {}, onDidChange: () => disposable },
      secrets: { get: async () => null, set: async () => {}, delete: async () => {}, protection: async () => 'unavailable' },
      grantedCapabilities: ['storage:own', 'settings:own', 'workspace:read', 'agent:read'],
      log() {},
    } as unknown as OrcaWorkerApi)
  }

  beforeEach(() => {
    tmp = mkdtempSync(join(os.tmpdir(), 'cq-worker-metrics-'))
    prevEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
    rpc = new Map()
    const bin = join(tmp, 'bin')
    mkdirSync(bin)
    writeFileSync(
      join(bin, 'ssh'),
      `#!/bin/sh\ncase "$*" in *host-metrics*) echo $$ > "${pidFile()}"; echo '{"cores":8,"load1":1,"memAvailKb":10,"memTotalKb":20,"swapTotalKb":30,"swapFreeKb":5}'; exec sleep 30;; esac\nexit 255\n`,
    )
    chmodSync(join(bin, 'ssh'), 0o755)
    orcaSays(false)
    const root = join(tmp, 'cq')
    mkdirSync(root)
    writeFileSync(
      join(root, 'config.json'),
      JSON.stringify({
        sshHosts: [
          { id: 'ssh:pod', name: 'pod', sshTarget: 'pod', remotePort: 0, enabled: true, remoteSetupAt: 1, connectionMode: 'direct', directUrl: 'http://127.0.0.1:1' },
        ],
      }),
    )
    Object.assign(process.env, {
      HOME: tmp, COMMAND_QUEUE_HOME: root, COMMAND_QUEUE_DIR: join(tmp, 'state'), ORCA_CMD: join(bin, 'orca'), PATH: `${bin}:${process.env.PATH}`,
    })
  })

  afterEach(async () => {
    await deactivate()
    for (const k of ENV_KEYS) {
      if (prevEnv[k] === undefined) delete process.env[k]
      else process.env[k] = prevEnv[k]
    }
    rmSync(tmp, { recursive: true, force: true })
  })

  it('reads a host that Orca is connected to, and ends the connection with the worker', async () => {
    orcaSays(true)
    await start()
    for (let i = 0; i < 80 && !(await pod()); i++) await sleep(100)
    assert.equal((await pod())?.swapTotalKb, 30)
    const pid = Number(readFileSync(pidFile(), 'utf8'))
    assert.equal(pidAlive(pid), true)
    await deactivate()
    for (let i = 0; i < 30 && pidAlive(pid); i++) await sleep(50)
    assert.equal(pidAlive(pid), false)
  })

  it('opens no connection to a silent host, then reads it when its CLI calls, and knows the workspace', async () => {
    await start()
    await sleep(3600)
    assert.equal(existsSync(pidFile()), false)
    const info = JSON.parse(readFileSync(join(tmp, 'cq', 'broker.json'), 'utf8'))
    const client = createBrokerClient({ ...info, hostId: 'ssh:pod', hostName: 'pod' })
    await client.enqueue({ queue: 'tests', priority: 'normal', cwd: '/tmp', command: 'run a', pid: 1, workspaceId: 'repo::/srv/api', machine: readMachineMetrics() })
    const { status } = (await rpc.get('state.get')!(undefined, {})) as PanelStatePayload
    assert.equal(status.queues.find((q) => q.queue === 'tests')?.holders[0]?.workspaceName, 'api')
    for (let i = 0; i < 80 && (await pod())?.swapTotalKb !== 30; i++) await sleep(100)
    assert.equal((await pod())?.swapTotalKb, 30)
  })
})
