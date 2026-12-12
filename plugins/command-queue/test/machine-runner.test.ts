import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { createQueueBroker } from '../src/core/broker.ts'
import { normalizeConfig } from '../src/core/config.ts'

const CLI = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url))
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function run(root: string, queue: string, command: string[], extra: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, [CLI, 'run', `--queue=${queue}`, '--slots=99', '--', ...command], {
    cwd: root,
    env: { ...process.env, HOME: root, COMMAND_QUEUE_HOME: root, COMMAND_QUEUE_DIR: join(root, 'legacy'), COMMAND_QUEUE_HELD: '', CI: '', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const done = new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', code => resolve(code ?? 1))
  })
  return { child, done, stderr: () => stderr }
}

async function until(check: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await pause(25)
  }
  assert.fail('condition not reached')
}

describe('bundled machine profile runner', { skip: process.platform !== 'darwin' }, () => {
  it('uses the same admission offline, after broker restart, and beyond broker heartbeat TTL', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-bundle-'))
    const log = join(root, 'events')
    const config = normalizeConfig({ profile: 'claude-macos', queues: { tests: 1, e2e: 1 }, machineSlots: 1 })
    const canonical = join(root, '.agents', 'command-queue')
    mkdirSync(canonical, { recursive: true })
    writeFileSync(join(canonical, 'config.json'), JSON.stringify(config))
    const options = { getConfig: () => config, stateDir: join(root, 'legacy'), machineStateDir: join(root, '.agents', 'command-queue', 'machine-state'), preferredPort: 0, holderTtlMs: 40 }
    let broker = createQueueBroker(options)
    let first: ReturnType<typeof run> | undefined
    let second: ReturnType<typeof run> | undefined
    const command = (tag: string, ms: number) => [process.execPath, '-e', `const fs=require('fs');fs.appendFileSync(${JSON.stringify(log)},'${tag}:start\\n');setTimeout(()=>fs.appendFileSync(${JSON.stringify(log)},'${tag}:end\\n'),${ms})`]
    try {
      first = run(root, 'tests', command('offline', 1200), { COMMAND_QUEUE_BROKER_URL: 'http://127.0.0.1:1', COMMAND_QUEUE_BROKER_TOKEN: 'offline' })
      await until(() => { try { return readFileSync(log, 'utf8').includes('offline:start') } catch { return false } })
      let info = await broker.start()
      await pause(100)
      assert.equal(broker.status().queues.flatMap(q => q.holders).length, 1, 'broker TTL cannot expire a durable work family')
      await broker.stop()
      broker = createQueueBroker(options)
      info = await broker.start()
      assert.equal(broker.status().queues.flatMap(q => q.holders).length, 1, 'broker restart retains the offline work family')
      second = run(root, 'e2e', command('online', 50), { COMMAND_QUEUE_BROKER_URL: info.url, COMMAND_QUEUE_BROKER_TOKEN: info.token, CI: '1', COMMAND_QUEUE_HELD: 'fake:99' })
      assert.equal(await first.done, 0, first.stderr())
      assert.equal(await second.done, 0, second.stderr())
      assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['offline:start', 'offline:end', 'online:start', 'online:end'])
    } finally {
      first?.child.kill('SIGKILL')
      second?.child.kill('SIGKILL')
      await broker.stop()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
