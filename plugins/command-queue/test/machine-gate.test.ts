import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
const runner = new URL('../src/core/runner.ts', import.meta.url).href
const script = `import {runQueuedCommand} from ${JSON.stringify(runner)}; import {normalizeConfig} from ${JSON.stringify(new URL('../src/core/config.ts', import.meta.url).href)}; const o=JSON.parse(process.env.TEST_OPTIONS); process.exitCode=await runQueuedCommand({...o,config:process.env.TEST_READ_CONFIG?undefined:normalizeConfig({queues:{tests:1,e2e:1},profile:'claude-macos',...JSON.parse(process.env.TEST_PROFILE||'{}')})});`
function launch(root: string, queue: string, command: string[], extra: NodeJS.ProcessEnv = {}, cwd = root) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd, env: { ...process.env, CI: '', HOME: root, COMMAND_QUEUE_HELD: '', COMMAND_QUEUE_HOME: root, COMMAND_QUEUE_DIR: join(root, 'state'), TEST_OPTIONS: JSON.stringify({ queue, priority: 'normal', timeoutMs: 10000, command, cwd, slots: 64, heartbeatMs: 50 }), ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', c => { stderr += c; })
  const done = new Promise<number>((resolve, reject) => { child.once('error', reject); child.once('exit', (c, s) => resolve(c ?? (s ? 128 : 1))); })
  return { child, done, stderr: () => stderr }
}

function timed(file: string, tag: string, ms = 200) { return [process.execPath, '-e', `const fs=require('fs');fs.appendFileSync(${JSON.stringify(file)},JSON.stringify({tag:${JSON.stringify(tag)},event:'start',t:Date.now()})+'\\n');setTimeout(()=>{fs.appendFileSync(${JSON.stringify(file)},JSON.stringify({tag:${JSON.stringify(tag)},event:'end',t:Date.now()})+'\\n')},${ms})`]; }
function events(file: string): {
  tag: string
  event: string
  t: number
}[] { return readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l)); }
async function until(test: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (test())
      return
    await new Promise(r => setTimeout(r, 25))
  }
  assert.fail('condition not reached')
}
describe('durable macOS machine admission', { skip: process.platform !== 'darwin' }, () => {
  it('serializes different lanes and projects even with --slots=64, forged held env and CI', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-gate-'))
    const file = join(root, 'events')
    mkdirSync(join(root, 'other'))
    try {
      const a = launch(root, 'tests', timed(file, 'a', 350))
      await until(() => {
        try {
          return events(file).length > 0
        }
        catch {
          return false
        }
      })
      const b = launch(root, 'e2e', timed(file, 'b'), { COMMAND_QUEUE_HELD: 'fake:99', COMMAND_QUEUE_MACHINE_LEASE: 'fake/forged', CI: '1', COMMAND_QUEUE_HOME: join(root, 'alternative'), COMMAND_QUEUE_DIR: join(root, 'alternative-state') }, join(root, 'other'))
      assert.equal(await a.done, 0, a.stderr())
      assert.equal(await b.done, 0, b.stderr())
      const e = events(file)
      assert.deepEqual(e.map(x => `${x.tag}:${x.event}`), ['a:start', 'a:end', 'b:start', 'b:end'])
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
describe('durable macOS lease lifecycle', { skip: process.platform !== 'darwin' }, () => {
  it('retains the machine slot after a SIGKILL wrapper while work is still alive', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-orphan-'))
    const file = join(root, 'events')
    try {
      const a = launch(root, 'tests', timed(file, 'orphan', 1000))
      await until(() => {
        try {
          return events(file).length > 0
        }
        catch {
          return false
        }
      })
      a.child.kill('SIGKILL')
      await a.done
      const b = launch(root, 'e2e', timed(file, 'next', 100))
      assert.equal(await b.done, 0, b.stderr())
      assert.deepEqual(events(file).map(x => `${x.tag}:${x.event}`), ['orphan:start', 'orphan:end', 'next:start', 'next:end'])
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('allows serial nesting while serializing sibling invocations under the same lease', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-nested-'))
    const file = join(root, 'events')
    const nestedScript = `import {spawn} from 'node:child_process';const opts=JSON.parse(process.env.TEST_OPTIONS);const run=(command)=>new Promise((resolve,reject)=>{const c=spawn(process.execPath,['--input-type=module','-e',${JSON.stringify(script)}],{env:{...process.env,TEST_OPTIONS:JSON.stringify({...opts,command})},stdio:'inherit'});c.on('error',reject);c.on('exit',code=>code===0?resolve():reject(new Error('nested exit '+code)))});await Promise.all(${JSON.stringify([timed(file, 'one'), timed(file, 'two')])}.map(run));`
    try {
      const a = launch(root, 'tests', [process.execPath, '--input-type=module', '-e', nestedScript])
      assert.equal(await a.done, 0, a.stderr())
      const e = events(file)
      assert.equal(e.length, 4)
      assert.equal(e[0]!.event, 'start')
      assert.equal(e[1]!.event, 'end')
      assert.equal(e[0]!.tag, e[1]!.tag)
      assert.equal(e[2]!.event, 'start')
      assert.equal(e[3]!.event, 'end')
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
describe('durable macOS cancellation', { skip: process.platform !== 'darwin' }, () => {
  it('cancels a waiter without running and stops live grandchildren before granting the next job', async () => {
    const { machineGateSnapshot, stopMachineHolder } = await import('../src/core/machine-gate.ts')
    const { normalizeConfig } = await import('../src/core/config.ts')
    const root = mkdtempSync(join(os.tmpdir(), 'machine-cancel-'))
    const file = join(root, 'events')
    const pidfile = join(root, 'pid')
    const state = join(root, '.agents', 'command-queue', 'machine-state')
    const config = normalizeConfig({ profile: 'claude-macos' })
    let first: ReturnType<typeof launch> | undefined
    let waiter: ReturnType<typeof launch> | undefined
    try {
      const childScript = `const fs=require('fs');fs.writeFileSync(${JSON.stringify(pidfile)},String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},100)`
      first = launch(root, 'tests', [process.execPath, '-e', `const{spawn}=require('child_process');spawn(process.execPath,['-e',${JSON.stringify(childScript)}],{stdio:'inherit'});setInterval(()=>{},100)`])
      await until(() => {
        try {
          return Number(readFileSync(pidfile, 'utf8')) > 0
        }
        catch {
          return false
        }
      })
      waiter = launch(root, 'e2e', timed(file, 'cancelled'))
      await until(() => machineGateSnapshot(state, config).tickets.length > 0)
      waiter.child.kill('SIGTERM')
      assert.equal(await waiter.done, 130, waiter.stderr())
      assert.equal(machineGateSnapshot(state, config).tickets.length, 0)
      const next = launch(root, 'e2e', timed(file, 'next'))
      await until(() => machineGateSnapshot(state, config).tickets.length > 0)
      const holder = machineGateSnapshot(state, config).holders[0]!
      const stopped = stopMachineHolder(state, holder.id, { graceMs: 100 })
      assert.equal(stopped.ok, true, stopped.reason)
      assert.notEqual(await first.done, 0)
      assert.equal(await next.done, 0, next.stderr())
      assert.deepEqual(events(file).map(e => `${e.tag}:${e.event}`), ['next:start', 'next:end'])
      const pid = Number(readFileSync(pidfile, 'utf8'))
      assert.throws(() => process.kill(pid, 0))
    }
    finally {
      try {
        for (const holder of machineGateSnapshot(state, config).holders)
          stopMachineHolder(state, holder.id, { graceMs: 100 })
      }
      catch { }
      first?.child.kill('SIGKILL')
      waiter?.child.kill('SIGKILL')
      rmSync(root, { recursive: true, force: true })
    }
  })
})
describe('cancellation after direct child exit', { skip: process.platform !== 'darwin' }, () => {
  it('keeps cancellation attached while an orphan grandchild drains', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-drain-'))
    const pidfile = join(root, 'pid')
    let pid = 0
    let job: ReturnType<typeof launch> | undefined
    try {
      const childScript = `require('fs').writeFileSync(${JSON.stringify(pidfile)},String(process.pid));setInterval(()=>{},100)`
      job = launch(root, 'tests', [process.execPath, '-e', `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(childScript)}],{stdio:'ignore'});c.unref()`])
      await until(() => {
        try {
          pid = Number(readFileSync(pidfile, 'utf8'))
          return pid > 0
        }
        catch {
          return false
        }
      })
      await new Promise(r => setTimeout(r, 150))
      job.child.kill('SIGTERM')
      assert.equal(await job.done, 130, job.stderr())
      await until(() => {
        try {
          process.kill(pid, 0)
          return false
        }
        catch {
          return true
        }
      })
    }
    finally {
      if (pid)
        try {
          process.kill(pid, 'SIGKILL')
        }
        catch { }
      job?.child.kill('SIGKILL')
      rmSync(root, { recursive: true, force: true })
    }
  })
})
describe('machine and lane policy', { skip: process.platform !== 'darwin' }, () => {
  it('admits a free lane with machine=2 while two jobs in a one-slot lane remain serialized', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-lanes-'))
    const file = join(root, 'events')
    const env = { TEST_PROFILE: JSON.stringify({ machineSlots: 2 }), COMMAND_QUEUE_SLOTS_TESTS: '99' }
    try {
      const a = launch(root, 'tests', timed(file, 'tests-a', 700), env)
      await until(() => {
        try {
          return events(file).length > 0
        }
        catch {
          return false
        }
      })
      const b = launch(root, 'tests', timed(file, 'tests-b', 100), env)
      const c = launch(root, 'e2e', timed(file, 'e2e', 100), env)
      for (const job of [a, b, c])
        assert.equal(await job.done, 0, job.stderr())
      const e = events(file)
      const at = (tag: string, event: string) => e.find(e => e.tag === tag && e.event === event)!.t
      assert.ok(at('e2e', 'start') < at('tests-a', 'end'))
      assert.ok(at('tests-b', 'start') >= at('tests-a', 'end'))
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('orders gate before normal, permits move only within its tier, and ignores a stale release', async () => {
    const { normalizeConfig } = await import('../src/core/config.ts')
    const { enqueueMachineTicket, claimMachineTicket, moveMachineTicket, machineGateSnapshot, finishMachineBranch } = await import('../src/core/machine-gate.ts')
    const root = mkdtempSync(join(os.tmpdir(), 'machine-order-'))
    const config = normalizeConfig({ profile: 'claude-macos' })
    const enqueue = (command: string, priority: 'gate' | 'normal' = 'normal') => enqueueMachineTicket(root, config, { queue: 'tests', command, priority, cwd: root })
    try {
      const first = enqueue('first')
      const second = enqueue('second')
      const gate = enqueue('gate', 'gate')
      assert.equal(moveMachineTicket(root, second.id, 'top').ok, true)
      assert.deepEqual(machineGateSnapshot(root, config).tickets.map(t => t.command), ['gate', 'second', 'first'])
      assert.equal(claimMachineTicket(root, config, second.id), null)
      const held = claimMachineTicket(root, config, gate.id)!
      assert.ok(held)
      assert.equal(finishMachineBranch(root, held.leaseId, held.branchId), true)
      const successor = claimMachineTicket(root, config, second.id)!
      assert.ok(successor)
      finishMachineBranch(root, held.leaseId, held.branchId)
      assert.equal(machineGateSnapshot(root, config).holders[0]?.id, successor.leaseId)
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
describe('live operator policy', { skip: process.platform !== 'darwin' }, () => {
  it('applies a lower lane cap to already queued tickets', async () => {
    const { normalizeConfig } = await import('../src/core/config.ts')
    const { enqueueMachineTicket, claimMachineTicket } = await import('../src/core/machine-gate.ts')
    const root = mkdtempSync(join(os.tmpdir(), 'machine-policy-'))
    const original = normalizeConfig({ profile: 'claude-macos', machineSlots: 2, queues: { tests: 2 } })
    const lowered = normalizeConfig({ profile: 'claude-macos', machineSlots: 2, queues: { tests: 1 } })
    const input = { queue: 'tests', command: 'work', cwd: root, priority: 'normal' as const }
    try {
      const a = enqueueMachineTicket(root, original, input)
      assert.ok(claimMachineTicket(root, original, a.id))
      const b = enqueueMachineTicket(root, original, input)
      assert.equal(claimMachineTicket(root, lowered, b.id), null)
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
describe('canonical machine profile activation', { skip: process.platform !== 'darwin' }, () => {
  it('keeps canonical profile and policy when a caller changes legacy config/state paths', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-canonical-'))
    const file = join(root, 'events')
    const canonical = join(root, '.agents', 'command-queue')
    mkdirSync(canonical, { recursive: true })
    writeFileSync(join(canonical, 'config.json'), JSON.stringify({ profile: 'claude-macos', machineSlots: 1 }))
    try {
      const a = launch(root, 'tests', timed(file, 'a', 400), { TEST_READ_CONFIG: '1' })
      await until(() => {
        try {
          return events(file).length > 0
        }
        catch {
          return false
        }
      })
      const b = launch(root, 'e2e', timed(file, 'b', 50), { TEST_READ_CONFIG: '1', COMMAND_QUEUE_HOME: join(root, 'other'), COMMAND_QUEUE_DIR: join(root, 'other-state'), CI: '1' })
      assert.equal(await a.done, 0, a.stderr())
      assert.equal(await b.done, 0, b.stderr())
      assert.deepEqual(events(file).map(e => `${e.tag}:${e.event}`), ['a:start', 'a:end', 'b:start', 'b:end'])
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
describe('corrupt durable state', { skip: process.platform !== 'darwin' }, () => {
  it('refuses admission instead of dropping a malformed active lease', async () => {
    const { normalizeConfig } = await import('../src/core/config.ts')
    const { machineGateSnapshot } = await import('../src/core/machine-gate.ts')
    const root = mkdtempSync(join(os.tmpdir(), 'machine-corrupt-'))
    const dir = join(root, 'machine-v1')
    mkdirSync(dir)
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ version: 1, sequence: 0, tickets: [], holders: [{ id: 'existing', branches: [] }] }))
    try {
      assert.throws(() => machineGateSnapshot(root, normalizeConfig({ profile: 'claude-macos' })), /Invalid machine gate state/)
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
describe('macOS inherited descriptor lock', { skip: process.platform !== 'darwin' }, () => {
  it('holds the transaction lock after lockf exits and releases it when its descriptor closes', () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-lock-'))
    const path = join(root, 'lock')
    const fd = openSync(path, 'a+')
    const lock = (descriptor: number) => spawnSync('/usr/bin/lockf', ['-s', '-t', '0', '3'], { stdio: ['ignore', 'ignore', 'pipe', descriptor] }).status
    try {
      assert.equal(lock(fd), 0)
      const contender = openSync(path, 'a+')
      try {
        assert.equal(lock(contender), 75)
      }
      finally {
        closeSync(contender)
      }
    }
    finally {
      closeSync(fd)
    }
    const successor = openSync(path, 'a+')
    try {
      assert.equal(lock(successor), 0)
      assert.equal(existsSync(path), true)
    }
    finally {
      closeSync(successor)
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('timezone-independent process identity', { skip: process.platform !== 'darwin' }, () => {
  it('retains live admission when another caller uses a different TZ', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'machine-timezone-'))
    const file = join(root, 'events')
    try {
      const first = launch(root, 'tests', timed(file, 'utc', 500), { TZ: 'UTC' })
      await until(() => { try { return events(file).length > 0 } catch { return false } })
      const second = launch(root, 'e2e', timed(file, 'honolulu', 50), { TZ: 'Pacific/Honolulu' })
      assert.equal(await first.done, 0, first.stderr())
      assert.equal(await second.done, 0, second.stderr())
      assert.deepEqual(events(file).map(event => `${event.tag}:${event.event}`), ['utc:start', 'utc:end', 'honolulu:start', 'honolulu:end'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('nesting from a retained orphan family', { skip: process.platform !== 'darwin' }, () => {
  it('lets an orphan descendant inherit while unrelated callers with copied lease env keep waiting', async () => {
    const { machineGateSnapshot } = await import('../src/core/machine-gate.ts')
    const { normalizeConfig } = await import('../src/core/config.ts')
    const root = mkdtempSync(join(os.tmpdir(), 'machine-orphan-nested-'))
    const file = join(root, 'events')
    const ready = join(root, 'ready')
    const result = join(root, 'result')
    const config = normalizeConfig({ profile: 'claude-macos', machineSlots: 1 })
    const state = join(root, '.agents', 'command-queue', 'machine-state')
    const orphanScript = `
      import { writeFileSync } from 'node:fs';
      import { runQueuedCommand } from ${JSON.stringify(runner)};
      writeFileSync(${JSON.stringify(ready)},process.env.COMMAND_QUEUE_MACHINE_LEASE);
      await new Promise(resolve=>setTimeout(resolve,500));
      const code=await runQueuedCommand({queue:'e2e',priority:'normal',timeoutMs:1000,command:${JSON.stringify(timed(file, 'nested', 100))},config:${JSON.stringify(config)}});
      writeFileSync(${JSON.stringify(result)},String(code));
    `
    let outer: ReturnType<typeof launch> | undefined
    let unrelated: ReturnType<typeof launch> | undefined
    try {
      outer = launch(root, 'tests', [process.execPath, '-e', `const child=require('child_process').spawn(process.execPath,['--input-type=module','-e',${JSON.stringify(orphanScript)}],{stdio:'ignore'});child.unref()`])
      await until(() => existsSync(ready))
      await until(() => machineGateSnapshot(state, config).holders[0]?.branches[0]?.finished === true)
      assert.equal(machineGateSnapshot(state, config).holders.length, 1, 'direct child exit retains the family lease')
      unrelated = launch(root, 'e2e', timed(file, 'unrelated', 50), { COMMAND_QUEUE_MACHINE_LEASE: readFileSync(ready, 'utf8') })
      assert.equal(await outer.done, 0, outer.stderr())
      assert.equal(await unrelated.done, 0, unrelated.stderr())
      assert.equal(readFileSync(result, 'utf8'), '0', 'the orphan descendant must inherit instead of waiting for itself')
      assert.deepEqual(events(file).map(event => `${event.tag}:${event.event}`), ['nested:start', 'nested:end', 'unrelated:start', 'unrelated:end'])
    } finally {
      outer?.child.kill('SIGKILL')
      unrelated?.child.kill('SIGKILL')
      rmSync(root, { recursive: true, force: true })
    }
  })
})
