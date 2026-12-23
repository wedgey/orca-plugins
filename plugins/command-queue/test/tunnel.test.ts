import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createSshTunnelManager } from '../src/core/ssh.ts'

describe('SSH tunnel ports', () => {
  let tmp = ''
  const prevPath = process.env.PATH
  const file = (name: string) => join(tmp, name)
  beforeEach(() => {
    tmp = mkdtempSync(join(os.tmpdir(), 'cq-tunnel-'))
    process.env.PATH = `${tmp}${delimiter}${prevPath}`
    // Port 0 gets 51923. A fixed port is taken for as long as the file `taken` exists.
    writeFileSync(
      file('ssh'),
      `#!/bin/sh
port=$(echo "$*" | sed 's/.*127.0.0.1:\\([0-9]*\\):127.0.0.1.*/\\1/')
echo "$port" >> "${file('ports')}"
echo $$ > "${file('pid')}"
if [ "$port" = 0 ]; then echo "Allocated port 51923 for remote forward to 127.0.0.1:47830" >&2
elif [ -e "${file('taken')}" ]; then [ -e "${file('slow')}" ] && sleep 2; echo "Error: remote port forwarding failed for listen port $port" >&2; exit 255; fi
exec sleep 60
`,
    )
    chmodSync(file('ssh'), 0o755)
  })
  afterEach(() => {
    process.env.PATH = prevPath
    rmSync(tmp, { recursive: true, force: true })
  })
  const ports = () => (existsSync(file('ports')) ? readFileSync(file('ports'), 'utf8').trim().split('\n') : [])
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i++) await sleep(50)
    assert.ok(done(), JSON.stringify(ports()))
  }

  it('reports a saved port once per connection, so the worker can write the address on the host again', async () => {
    const given: number[] = []
    const tunnels = createSshTunnelManager(undefined, (_host, port) => given.push(port), 20)
    try {
      tunnels.sync([{ id: 'ssh:box', name: 'box', sshTarget: 'box', remotePort: 45678, enabled: true }], 47830)
      await until(() => given.length === 1)
      await sleep(300)
      assert.deepEqual([given, ports()], [[45678], ['45678']])
    } finally {
      tunnels.stopAll()
    }
  })

  it('takes a new port also when a slow host reports the collision late', async () => {
    writeFileSync(file('taken'), '')
    writeFileSync(file('slow'), '')
    const tunnels = createSshTunnelManager(undefined, undefined, 20)
    try {
      tunnels.sync([{ id: 'ssh:box', name: 'box', sshTarget: 'box', remotePort: 45678, enabled: true }], 47830)
      for (let i = 0; i < 400 && !ports().includes('0'); i++) await sleep(50)
      assert.deepEqual(ports(), [...Array(4).fill('45678'), '0'])
    } finally {
      tunnels.stopAll()
    }
  })

  it('asks for the same port after a lost connection, and for a new one only when that port stays taken', async () => {
    const given: number[] = []
    const tunnels = createSshTunnelManager(undefined, (_host, port) => given.push(port), 20)
    try {
      tunnels.sync([{ id: 'ssh:box', name: 'box', sshTarget: 'box', remotePort: 0, enabled: true }], 47830)
      await until(() => given.length === 1)
      writeFileSync(file('taken'), '')
      process.kill(Number(readFileSync(file('pid'), 'utf8')))
      await until(() => given.length === 2)
      assert.deepEqual(ports(), ['0', ...Array(4).fill('51923'), '0'])
    } finally {
      tunnels.stopAll()
    }
  })
})
