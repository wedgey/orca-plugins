import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createQueueBroker } from '../src/core/broker.ts'
import { normalizeConfig } from '../src/core/config.ts'
import type { QueueConfig } from '../src/core/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'dist', 'cli.mjs')

function runCliAsync(
  args: string[],
  env: NodeJS.ProcessEnv,
): { promise: Promise<{ code: number; stdout: string; stderr: string }>; kill: () => void } {
  const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (c: Buffer) => {
    stdout += c.toString('utf8')
  })
  child.stderr.on('data', (c: Buffer) => {
    stderr += c.toString('utf8')
  })
  const promise = new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    child.on('exit', (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })
  return { promise, kill: () => child.kill('SIGKILL') }
}

describe('end-to-end bundled CLI runner', () => {
  it('serializes runs across hosts in shared mode and cancels via broker stop', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-e2e-'))
    let config: QueueConfig = normalizeConfig({ hostScope: 'shared', queues: { tests: 1, e2e: 1, default: 1 } })
    const broker = createQueueBroker({
      getConfig: () => config,
      setConfig: (n) => {
        config = n
      },
      stateDir: join(tmp, 'state'),
      brokerFile: join(tmp, 'broker.json'),
      token: 'e2e-token',
      preferredPort: 0,
    })
    let killLong: (() => void) | null = null
    try {
      const info = await broker.start()
      const baseEnv: NodeJS.ProcessEnv = {
        ...process.env,
        CI: '',
        COMMAND_QUEUE_HELD: '',
        COMMAND_QUEUE_HOME: tmp,
        COMMAND_QUEUE_DIR: join(tmp, 'state'),
        COMMAND_QUEUE_BROKER_URL: info.url,
        COMMAND_QUEUE_BROKER_TOKEN: info.token,
      }

      // Start two timestamped jobs from different hosts on 1 shared slot: they must not overlap
      const script =
        'const start = Date.now(); setTimeout(() => { console.log(JSON.stringify({ start, end: Date.now() })); }, 350);'
      const p1 = runCliAsync(['run', '--queue=tests', '--', process.execPath, '-e', script], {
        ...baseEnv,
        COMMAND_QUEUE_HOST_ID: 'local',
        COMMAND_QUEUE_HOST_NAME: 'local',
      }).promise
      await new Promise((r) => setTimeout(r, 80))
      const p2 = runCliAsync(['run', '--queue=tests', '--', process.execPath, '-e', `${script} // second`], {
        ...baseEnv,
        COMMAND_QUEUE_HOST_ID: 'ssh:box',
        COMMAND_QUEUE_HOST_NAME: 'box',
      }).promise

      const [r1, r2] = await Promise.all([p1, p2])
      assert.equal(r1.code, 0)
      assert.equal(r2.code, 0)
      const t1 = JSON.parse(r1.stdout.trim()) as { start: number; end: number }
      const t2 = JSON.parse(r2.stdout.trim()) as { start: number; end: number }
      assert.ok(
        t2.start >= t1.end - 50 || t1.start >= t2.end - 50,
        `Expected serialized runs in shared mode, got t1=${JSON.stringify(t1)} t2=${JSON.stringify(t2)}`,
      )

      // Start a long-running job and stop it remotely through the broker
      const longJob = runCliAsync(['run', '--queue=tests', '--', process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
        ...baseEnv,
        COMMAND_QUEUE_HOST_ID: 'ssh:box',
        COMMAND_QUEUE_HOST_NAME: 'box',
      })
      killLong = longJob.kill
      let found = false
      for (let i = 0; i < 150; i += 1) {
        const st = broker.status()
        const h = st.queues.flatMap((q) => q.holders).find((x) => x.hostId === 'ssh:box')
        if (h) {
          found = true
          const stopped = broker.stopHolder({ hostId: 'ssh:box', queue: 'tests', slot: h.slot })
          assert.equal(stopped.ok, true)
          break
        }
        await new Promise((r) => setTimeout(r, 100))
      }
      assert.equal(found, true)
      const longRes = await longJob.promise
      killLong = null
      assert.notEqual(longRes.code, 0)
    } finally {
      killLong?.()
      await broker.stop()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('falls back to local file queue when offline and handles claude & codex hooks', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-offline-'))
    try {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        CI: '',
        COMMAND_QUEUE_HELD: '',
        HOME: tmp,
        COMMAND_QUEUE_HOME: join(tmp, '.agents', 'command-queue'),
        COMMAND_QUEUE_DIR: join(tmp, 'state'),
        COMMAND_QUEUE_BROKER_URL: 'http://127.0.0.1:1',
        COMMAND_QUEUE_BROKER_TOKEN: 'unreachable',
      }
      const runRes = await runCliAsync(['run', '--queue=tests', '--', process.execPath, '-e', 'console.log("offline-ok")'], env).promise
      assert.equal(runRes.code, 0)
      assert.equal(runRes.stdout.trim(), 'offline-ok')

      // Claude hook exits 2 with stderr message for bare heavy command
      const claude = spawnSync(process.execPath, [CLI, 'hook', 'claude'], {
        env,
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'pnpm test' }, cwd: tmp }),
        encoding: 'utf8',
      })
      assert.equal(claude.status, 2)
      assert.match(claude.stderr, /command-queue.*run --queue=tests/)

      // Codex hook exits 0 with PreToolUse deny JSON
      const codex = spawnSync(process.execPath, [CLI, 'hook', 'codex'], {
        env,
        input: JSON.stringify({ tool_name: 'exec_command', tool_input: { cmd: 'pytest' }, cwd: tmp }),
        encoding: 'utf8',
      })
      assert.equal(codex.status, 0)
      const parsed = JSON.parse(codex.stdout) as { hookSpecificOutput?: { permissionDecision?: string } }
      assert.equal(parsed.hookSpecificOutput?.permissionDecision, 'deny')

      // Scoped unit test passes both hooks
      const scoped = spawnSync(process.execPath, [CLI, 'hook', 'claude'], {
        env,
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'vitest run foo.test.ts' }, cwd: tmp }),
        encoding: 'utf8',
      })
      assert.equal(scoped.status, 0)

      // Antigravity hook: passes light commands with empty stdout (exit 0), denies npm run check by default, and overwrites CommandLine when autoRewriteClaude=true
      const agyPass = spawnSync(process.execPath, [CLI, 'hook', 'antigravity'], {
        env,
        input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'git status' } }, cwd: tmp }),
        encoding: 'utf8',
      })
      assert.equal(agyPass.status, 0)
      assert.equal(agyPass.stdout, '')

      const agyDeny = spawnSync(process.execPath, [CLI, 'hook', 'antigravity'], {
        env,
        input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'npm run check' } }, cwd: tmp }),
        encoding: 'utf8',
      })
      assert.equal(agyDeny.status, 0)
      const agyDenyOut = JSON.parse(agyDeny.stdout) as { decision?: string; reason?: string }
      assert.equal(agyDenyOut.decision, 'deny')
      assert.match(agyDenyOut.reason ?? '', /command-queue.*run --queue=tests/)

      spawnSync(process.execPath, [CLI, 'config', 'set', 'autoRewriteClaude=true'], { env, encoding: 'utf8' })
      const agyRewrite = spawnSync(process.execPath, [CLI, 'hook', 'antigravity'], {
        env,
        input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'npm run check' } }, cwd: tmp }),
        encoding: 'utf8',
      })
      assert.equal(agyRewrite.status, 0)
      const agyRewriteOut = JSON.parse(agyRewrite.stdout) as { decision?: string; overwrite?: { CommandLine?: string } }
      assert.equal(agyRewriteOut.decision, 'allow')
      assert.match(agyRewriteOut.overwrite?.CommandLine ?? '', /command-queue.*run --queue=tests/)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
