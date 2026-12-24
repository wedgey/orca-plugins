import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { probeAndWriteRemoteBroker, uninstallOnSshHost } from '../src/core/ssh.ts'
import activate, { deactivate } from '../src/worker/main.ts'

type ActionResult = { ok: boolean; message: string }

const ENV_KEYS = ['HOME', 'COMMAND_QUEUE_HOME', 'COMMAND_QUEUE_DIR', 'ORCA_CLI', 'ORCA_CMD', 'PATH'] as const

let tmp: string
let prevEnv: Record<string, string | undefined>
let rpc: Map<string, (input: unknown, ctx: unknown) => unknown>

function fakeOrca(): OrcaWorkerApi {
  const disposable = { dispose() {} }
  return {
    api: { major: 1, minor: 4 },
    commands: { register: () => disposable },
    events: { on: () => disposable },
    hooks: { on: () => disposable },
    host: { has: () => false, call: async () => ({}) },
    panels: {
      handle(name: string, fn: (input: unknown, ctx: unknown) => unknown) {
        rpc.set(name, fn)
        return disposable
      },
      post() {},
    },
    storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [], onDidChange: () => disposable },
    settings: { get: async () => ({}), set: async () => {}, onDidChange: () => disposable },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {}, protection: async () => 'unavailable' },
    grantedCapabilities: ['storage:own', 'settings:own', 'workspace:read', 'agent:read'],
    log() {},
  } as unknown as OrcaWorkerApi
}

const root = () => join(tmp, 'cq')
const sshLog = () => join(tmp, 'ssh.log')

async function startWorker(sshHosts: unknown[]): Promise<void> {
  mkdirSync(root(), { recursive: true })
  writeFileSync(join(root(), 'config.json'), JSON.stringify({ sshHosts }))
  await activate(fakeOrca())
}

beforeEach(() => {
  tmp = mkdtempSync(join(os.tmpdir(), 'cq-uninstall-'))
  prevEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  rpc = new Map()
  const bin = join(tmp, 'bin')
  mkdirSync(bin)
  // Fake ssh: logs its target, swallows the script, and fails for the "offline" target, with the reason after its exit.
  writeFileSync(
    join(bin, 'ssh'),
    `#!/bin/sh\ncat >/dev/null\nfor a; do [ "$a" = node ] && break; p="$a"; done\necho "$p" >> "${sshLog()}"\n[ "$p" = offline ] && { (sleep 0.2; echo "connect timed out" >&2) & exit 255; }\n[ "$p" = late ] && { (sleep 0.2; echo '{"directUrl":"http://10.0.0.1:4711"}') & exit 0; }\n[ "$p" = shared ] && { sleep 5 & exit 255; }\n[ "$p" = hang ] && exec sleep 5\nexit 0\n`,
  )
  chmodSync(join(bin, 'ssh'), 0o755)
  process.env.HOME = tmp
  process.env.COMMAND_QUEUE_HOME = root()
  process.env.COMMAND_QUEUE_DIR = join(tmp, 'state')
  process.env.ORCA_CLI = join(tmp, 'missing-orca')
  process.env.ORCA_CMD = join(bin, 'orca')
  writeFileSync(process.env.ORCA_CMD, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  process.env.PATH = `${bin}:${process.env.PATH}`
})

afterEach(async () => {
  await deactivate()
  for (const k of ENV_KEYS) {
    if (prevEnv[k] === undefined) delete process.env[k]
    else process.env[k] = prevEnv[k]
  }
  rmSync(tmp, { recursive: true, force: true })
})

describe('uninstall.all', () => {
  it('uninstalls from every set-up SSH host, then removes the local install', async () => {
    await startWorker([
      { id: 'ssh:box', name: 'box', sshTarget: 'box', remotePort: 0, enabled: false, remoteSetupAt: 1 },
      { id: 'ssh:hooks', name: 'hooks', sshTarget: 'hooks', remotePort: 0, enabled: false, installedHooks: ['claude'] },
      { id: 'ssh:never', name: 'never', sshTarget: 'never', remotePort: 0, enabled: false },
    ])

    const res = (await rpc.get('uninstall.all')!(undefined, {})) as ActionResult

    assert.equal(res.ok, true)
    assert.deepEqual(readFileSync(sshLog(), 'utf8').trim().split('\n').sort(), ['box', 'hooks'])
    assert.equal(existsSync(root()), false)
    assert.match(res.message, /Also uninstalled from (box, hooks|hooks, box)\./)
  })

  it('uninstalls everywhere it can and reports the hosts it could not reach', async () => {
    await startWorker([
      { id: 'ssh:box', name: 'box', sshTarget: 'box', remotePort: 0, enabled: false, remoteSetupAt: 1 },
      { id: 'ssh:offline', name: 'offline', sshTarget: 'offline', remotePort: 0, enabled: false, remoteSetupAt: 1 },
    ])

    const res = (await rpc.get('uninstall.all')!(undefined, {})) as ActionResult

    assert.equal(res.ok, false)
    assert.deepEqual(readFileSync(sshLog(), 'utf8').trim().split('\n').sort(), ['box', 'offline'])
    assert.equal(existsSync(root()), false)
    assert.match(res.message, /Also uninstalled from box\./)
    assert.match(res.message, /Could not uninstall from offline: connect timed out/)
  })

  it('still uninstalls from the hosts when a local step fails', async () => {
    mkdirSync(join(tmp, '.claude'))
    writeFileSync(join(tmp, '.claude', 'settings.json'), '[]')
    await startWorker([{ id: 'ssh:box', name: 'box', sshTarget: 'box', remotePort: 0, enabled: false, remoteSetupAt: 1 }])

    const res = (await rpc.get('uninstall.all')!(undefined, {})) as ActionResult

    assert.equal(res.ok, false)
    assert.deepEqual(readFileSync(sshLog(), 'utf8').trim().split('\n'), ['box'])
    assert.match(res.message, /Local uninstall failed: .*is not a JSON object/)
    assert.match(res.message, /Also uninstalled from box\./)
  })

  it('gives up on a host that does not answer in time', async () => {
    const res = await uninstallOnSshHost('hang', 200)

    assert.deepEqual(res, { ok: false, error: 'timed out after 0.2s' })
  })
})

describe('the end of an ssh command', () => {
  it('reads an answer that comes after the exit', async () => {
    const res = await probeAndWriteRemoteBroker({ sshTarget: 'late', candidateDirectUrls: [], brokerToken: 't', hostId: 'ssh:late', hostName: 'late' })
    assert.deepEqual(res, { ok: true, directUrl: 'http://10.0.0.1:4711' })
  })

  it('does not wait for a shared connection that holds the output open', async () => {
    const t0 = Date.now()
    assert.deepEqual(await uninstallOnSshHost('shared'), { ok: false, error: 'ssh exited with code 255' })
    assert.ok(Date.now() - t0 < 4000)
  })
})
