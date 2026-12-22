import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { CliError, CONTROL_PREFIX, CONTROL_ROOT, createCli, MASTER_HELD_MS, MASTER_RETRY_MS, reapMasters, remoteCommand, runJson, sshAlias } from './cli'

/** A real, empty folder for a test's master sockets. */
const scratch = () => mkdtempSync(join(tmpdir(), 'sa-test-'))

test('runJson says the folder is missing, not the CLI, when its folder is not on this computer', async () => {
  await assert.rejects(runJson(['gh'], ['--version'], '/no/such/dir'), (e: unknown) => e instanceof CliError && e.code === 'failed' && /\/no\/such\/dir/.test(e.message))
})

test('remoteCommand quotes every word for the remote shell and enters the folder first', () => {
  assert.equal(remoteCommand(['gh', 'api', '-f', "query=query { a(b: \"it's\") }"], '/work space'), "cd '/work space' && 'gh' 'api' '-f' 'query=query { a(b: \"it'\\''s\") }'")
  assert.equal(remoteCommand(['gh', 'repo']), "'gh' 'repo'")
})

test('sshAlias takes the ~/.ssh/config alias that matches the environment name, else the name', () => {
  const config = 'Host github.com\n  User git\nHost Contexory.devpod\n  ProxyCommand devpod ssh --stdio\nHost box\n  HostName dev.example.com\n'
  assert.equal(sshAlias('contexory.devpod', config), 'Contexory.devpod')
  assert.equal(sshAlias('dev.example.com', config), 'box')
  assert.equal(sshAlias('laptop', config), 'laptop')
  assert.equal(sshAlias('my laptop', config), null)
  assert.equal(sshAlias('a', 'Host a b\n'), 'a')
  assert.equal(sshAlias('b', 'Host a b\n'), 'b')
  assert.equal(sshAlias('x.example.com', 'Host *\n  HostName x.example.com\n'), 'x.example.com')
})

test('sshAlias never gives ssh an option as the host', () => {
  assert.equal(sshAlias('-oProxyCommand=touch${IFS}/tmp/x', ''), null)
  assert.equal(sshAlias('dev', 'Host -oProxyCommand=x\n  HostName dev\n'), null)
})

test('sshAlias does not give a Match block\'s HostName to the Host before it', () => {
  assert.equal(sshAlias('10.0.0.1', 'Host box\nMatch host x\n  HostName 10.0.0.1\n'), '10.0.0.1')
})

/** No folder for a master socket: every read connects on its own. */
const noMaster = {
  makeDir: () => {
    throw new Error('no folder')
  }
}

const ENVS = { ok: true, result: { environments: [{ id: 'env_dev', name: 'contexory.devpod' }] } }

/** A runner that answers `orca environment list` and records every call; `gh` gets `answer`. */
function runner(answer: () => unknown) {
  const calls: { files: string[]; args: string[]; cwd?: string }[] = []
  const run = async (files: string[], args: string[], cwd?: string) => {
    calls.push({ files, args, cwd })
    return args[0] === 'environment' ? ENVS : answer()
  }
  return { calls, run }
}

test('gh with an environment runs over ssh at its alias; local orca and gh never do', async () => {
  const { calls, run } = runner(() => ({ ok: 1 }))
  const cli = createCli({ run, sshConfig: () => 'Host Contexory.devpod\n', ...noMaster })
  assert.deepEqual(await cli('gh', ['repo', 'view'], { environment: 'env_dev' }), { ok: 1 })
  const ssh = calls.find((c) => c.files[0] === 'ssh')!
  assert.deepEqual(ssh.args.slice(-3), ['--', 'Contexory.devpod', "'gh' 'repo' 'view'"])
  assert.ok(ssh.args.includes('BatchMode=yes'))
  await cli('gh', ['repo', 'view'])
  await cli('orca', ['run-list'])
  assert.deepEqual(calls.slice(-2).map((c) => c.files[0]), ['gh', 'orca'])
})

test("orca with an environment runs the host's own CLI, whose folder a plain SSH command does not have on its PATH", async () => {
  const { calls, run } = runner(() => ({ ok: 1 }))
  const cli = createCli({ run, sshConfig: () => '', ...noMaster })
  const url = "https://x.test/?a=1&b='$(touch pwned)'"
  await cli('orca', ['tab', 'create', '--url', url], { environment: 'env_dev' })
  const home = scratch()
  mkdirSync(join(home, '.orca/cli/bin'), { recursive: true })
  writeFileSync(join(home, '.orca/cli/bin/orca'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 })
  const out = execFileSync('/bin/sh', ['-c', calls.at(-1)!.args.at(-1)!], { cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
  assert.equal(out, `tab\ncreate\n--url\n${url}\n`)
  assert.equal(existsSync(join(home, 'pwned')), false)
  rmSync(home, { recursive: true })
})

test('the ssh path keeps a rate limit, names the host on a failure, and never reads as a missing gh', async () => {
  let fail: CliError = new CliError('rate_limited', 'API rate limit exceeded')
  const { run } = runner(() => {
    throw fail
  })
  const cli = createCli({ run, sshConfig: () => '', ...noMaster })
  const code = (e: unknown) => e instanceof CliError && e
  await assert.rejects(cli('gh', ['api'], { environment: 'env_dev' }), (e: unknown) => code(e) && (e as CliError).code === 'rate_limited')
  fail = new CliError('failed', 'Permission denied (publickey)')
  await assert.rejects(cli('gh', ['api'], { environment: 'env_dev' }), (e: unknown) => code(e) && (e as CliError).code === 'failed' && (e as CliError).message === 'contexory.devpod: Permission denied (publickey)')
  fail = new CliError('not_found', 'CLI not found: tried ssh')
  await assert.rejects(cli('gh', ['api'], { environment: 'env_dev' }), (e: unknown) => code(e) && (e as CliError).code === 'failed' && /ssh/.test((e as CliError).message))
})

test('the alias is looked up once, and again after a lookup fails', async () => {
  let envs: unknown = { ok: true, result: { environments: [] } }
  const calls: string[] = []
  const run = async (files: string[], args: string[]) => {
    calls.push(files[0])
    return args[0] === 'environment' ? envs : {}
  }
  const cli = createCli({ run, sshConfig: () => '', ...noMaster })
  await assert.rejects(cli('gh', ['api'], { environment: 'env_dev' }), (e: unknown) => e instanceof CliError && /no saved environment env_dev/.test(e.message))
  envs = ENVS
  await cli('gh', ['api'], { environment: 'env_dev' })
  await cli('gh', ['api'], { environment: 'env_dev' })
  assert.deepEqual(calls, ['orca', 'orca', 'ssh', 'ssh'])
})

/** Fake ssh masters: each spawn is recorded with its args and can be ended, as ssh would on a lost host. */
function masters() {
  const spawned: { args: string[]; killed: boolean; exit(): void }[] = []
  const spawn = (file: string, args: string[]) => {
    assert.equal(file, 'ssh')
    const child = Object.assign(new EventEmitter(), {
      args,
      killed: false,
      kill: () => ((child.killed = true), child.emit('exit', null, 'SIGTERM')),
      exit: () => child.emit('exit', 255, null)
    })
    spawned.push(child)
    return child
  }
  return { spawned, spawn }
}
const control = (args: string[]) => args.find((a) => a.startsWith('ControlPath='))

test('every gh read on one host rides one master that the worker owns, and stop kills it', async () => {
  const { calls, run } = runner(() => ({ ok: 1 }))
  const { spawned, spawn } = masters()
  const dir = scratch()
  const cli = createCli({ run, sshConfig: () => 'Host contexory.devpod\n', spawn, makeDir: () => dir })
  await Promise.all([cli('gh', ['pr', 'list'], { environment: 'env_dev' }), cli('gh', ['api', 'graphql'], { environment: 'env_dev' })])
  await cli('gh', ['repo', 'view'], { environment: 'env_dev' })
  assert.equal(spawned.length, 1)
  const master = spawned[0].args
  assert.deepEqual(master.slice(0, 2), ['-o', `ControlPath=${dir}/0`])
  assert.equal(readFileSync(join(dir, 'pid'), 'utf8'), String(process.pid), 'the folder names the worker that owns it')
  for (const flag of ['-M', '-N', '-T', 'ControlPersist=no', 'BatchMode=yes', 'ServerAliveInterval=15', 'ServerAliveCountMax=3', 'ConnectTimeout=15']) assert.ok(master.includes(flag), flag)
  assert.deepEqual(master.slice(-2), ['--', 'contexory.devpod'])
  const reads = calls.filter((c) => c.files[0] === 'ssh')
  assert.equal(reads.length, 3)
  for (const r of reads) {
    assert.equal(control(r.args), `ControlPath=${dir}/0`)
    assert.ok(r.args.includes('ControlMaster=no'))
    assert.deepEqual(r.args.slice(-2, -1), ['contexory.devpod'])
  }
  cli.stop()
  assert.equal(spawned[0].killed, true)
  await cli('gh', ['repo', 'view'], { environment: 'env_dev' })
  assert.equal(spawned.length, 1, 'no master after stop')
  assert.equal(control(calls.at(-1)!.args), undefined, 'a read after stop connects on its own')
})

test('a host with no folder for a master socket keeps the one-shot ssh', async () => {
  const { calls, run } = runner(() => ({ ok: 1 }))
  const { spawned, spawn } = masters()
  const cli = createCli({ run, sshConfig: () => '', spawn, ...noMaster })
  await cli('gh', ['repo', 'view'], { environment: 'env_dev' })
  assert.equal(spawned.length, 0)
  assert.equal(control(calls.at(-1)!.args), undefined)
  // A user's `ControlMaster auto` with ControlPersist would fork a master that holds the read's stderr open.
  assert.ok(calls.at(-1)!.args.includes('ControlMaster=no'))
})

test('a master that exits is started again by the next read once its wait is over, the wait doubling per quick exit and starting over after one that held', async () => {
  let t = 0
  const { run } = runner(() => ({ ok: 1 }))
  const { spawned, spawn } = masters()
  const cli = createCli({ run, sshConfig: () => '', spawn, now: () => t, makeDir: scratch })
  const read = () => cli('gh', ['repo', 'view'], { environment: 'env_dev' })
  await read()
  spawned[0].exit()
  t += MASTER_RETRY_MS - 1
  await read()
  assert.equal(spawned.length, 1, 'not before the wait is over')
  t += 1
  await read()
  assert.equal(spawned.length, 2)
  spawned[1].exit()
  t += MASTER_RETRY_MS
  await read()
  assert.equal(spawned.length, 2, 'the second wait is twice the first')
  t += MASTER_RETRY_MS
  await read()
  assert.equal(spawned.length, 3)
  t += MASTER_HELD_MS
  spawned[2].exit()
  t += MASTER_RETRY_MS
  await read()
  assert.equal(spawned.length, 4, 'a master that held starts the wait over')
  cli.stop()
})

test('a read that ssh itself fails is tried once more on a connection of its own; the remote command\'s own failure is not', async () => {
  const devpod = new CliError('failed', '01:37:24 fatal unexpected end of JSON input', { exit: 255 })
  let fails = 1
  const { calls, run } = runner(() => {
    if (fails-- > 0) throw devpod
    return { ok: 1 }
  })
  const { spawn } = masters()
  const cli = createCli({ run, sshConfig: () => '', spawn, makeDir: scratch })
  assert.deepEqual(await cli('gh', ['pr', 'list'], { environment: 'env_dev' }), { ok: 1 })
  const ssh = calls.filter((c) => c.files[0] === 'ssh')
  assert.equal(ssh.length, 2)
  assert.ok(control(ssh[0].args))
  assert.equal(control(ssh[1].args), undefined)
  fails = 2
  await assert.rejects(cli('gh', ['pr', 'list'], { environment: 'env_dev' }), (e: unknown) =>
    e instanceof CliError && e.message === 'contexory.devpod: 01:37:24 fatal unexpected end of JSON input' && e.detail.command === 'gh pr list'
  )
  const gh = new CliError('failed', 'GraphQL: Could not resolve to a Repository', { exit: 1 })
  const { run: run2, calls: calls2 } = runner(() => {
    throw gh
  })
  const cli2 = createCli({ run: run2, sshConfig: () => '', spawn, makeDir: scratch })
  await assert.rejects(cli2('gh', ['api'], { environment: 'env_dev' }))
  assert.equal(calls2.filter((c) => c.files[0] === 'ssh').length, 1)
  cli.stop()
  cli2.stop()
})

test('the master socket\'s folder is short enough for a socket path on macOS', () => {
  // ssh binds `<path>.<16 random chars>` first, and sun_path holds 104 bytes on macOS; mkdtemp adds 6 characters.
  const path = join(CONTROL_ROOT, `${CONTROL_PREFIX}XXXXXX`, '0')
  assert.ok(path.length + 17 < 104, path)
})

test('stop removes the master folder, and a read after stop makes no folder', async () => {
  const { run } = runner(() => ({ ok: 1 }))
  const { spawn } = masters()
  const dir = scratch()
  const cli = createCli({ run, sshConfig: () => '', spawn, makeDir: () => dir })
  await cli('gh', ['repo', 'view'], { environment: 'env_dev' })
  cli.stop()
  assert.ok(!existsSync(dir))
  let made = 0
  const late = createCli({ run, sshConfig: () => '', spawn, makeDir: () => (made++, scratch()) })
  late.stop()
  await late('gh', ['repo', 'view'], { environment: 'env_dev' })
  assert.equal(made, 0)
})

test('runJson gives a failed process its exit code', async () => {
  await assert.rejects(runJson(['sh'], ['-c', 'echo nope >&2; exit 255']), (e: unknown) => e instanceof CliError && e.detail.exit === 255 && e.message === 'nope')
})

test('a stale socket left at the master\'s path is removed before the master starts, so the new one can bind it', async () => {
  const { run } = runner(() => ({ ok: 1 }))
  const { spawned, spawn } = masters()
  const dir = scratch()
  writeFileSync(join(dir, '0'), '')
  const cli = createCli({ run, sshConfig: () => '', spawn: (file, args) => (assert.ok(!existsSync(join(dir, '0'))), spawn(file, args)), makeDir: () => dir })
  await cli('gh', ['repo', 'view'], { environment: 'env_dev' })
  assert.equal(spawned.length, 1)
  cli.stop()
})

/** A root holding master folders as a crashed worker leaves them: 0700 like mkdtemp's, `pid` names the owner, the rest are listening sockets. */
function leftovers() {
  const root = scratch()
  const servers: Server[] = []
  const folder = async (name: string, pid: number | null, sockets: string[], mode = 0o700) => {
    const dir = join(root, name)
    mkdirSync(dir)
    chmodSync(dir, mode)
    if (pid !== null) writeFileSync(join(dir, 'pid'), String(pid))
    for (const s of sockets) {
      const server = createServer()
      servers.push(server)
      await new Promise<void>((r) => server.listen(join(dir, s), r))
    }
    return dir
  }
  const done = async () => {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))))
    rmSync(root, { recursive: true, force: true })
  }
  return { root, folder, done }
}

test('at start, a master folder whose worker died has each master told to exit and is removed; a live worker\'s folder is kept', async () => {
  const { root, folder, done } = leftovers()
  const dead = await folder('sa-ssh-dead', 111, ['0', '1'])
  const live = await folder('sa-ssh-live', 222, ['0'])
  const other = await folder('not-ours', 111, ['0'])
  const exited: string[] = []
  await reapMasters({ root, alive: (pid) => pid === 222, exit: async (socket) => void exited.push(socket) })
  assert.deepEqual(exited.sort(), [join(dead, '0'), join(dead, '1')])
  assert.ok(!existsSync(dead))
  assert.ok(existsSync(live))
  assert.ok(existsSync(other), 'only sa-ssh- folders are ours')
  await done()
})

test('a master folder with no pid file is removed once it is a day old, and kept while younger; a failing exit is ignored', async () => {
  const { root, folder, done } = leftovers()
  const old = await folder('sa-ssh-old', null, ['0'])
  const young = await folder('sa-ssh-young', null, [])
  const day = Date.now() / 1000 - 2 * 86_400
  utimesSync(old, day, day)
  await reapMasters({ root, alive: () => false, exit: () => Promise.reject(new Error('no master')) })
  assert.ok(!existsSync(old))
  assert.ok(existsSync(young))
  await done()
})

test('the reaper never follows a symlink: not a linked sa-ssh- folder, not a link inside one; and it skips a folder that is not 0700', async () => {
  const { root, folder, done } = leftovers()
  // Another user's link to the owner's own ControlMaster folder: owned by the owner, no pid file, over a day old.
  const personal = await folder('personal-cm', null, ['live'])
  const day = Date.now() / 1000 - 2 * 86_400
  utimesSync(personal, day, day)
  symlinkSync(personal, join(root, 'sa-ssh-link'))
  const open = await folder('sa-ssh-open', 111, ['0'], 0o755)
  const inside = await folder('sa-ssh-dead', 111, ['0'])
  symlinkSync(join(personal, 'live'), join(inside, '1'))
  const exited: string[] = []
  await reapMasters({ root, alive: () => false, exit: async (socket) => void exited.push(socket) })
  assert.deepEqual(exited, [join(inside, '0')])
  assert.ok(existsSync(join(personal, 'live')), 'the link\'s target is untouched')
  assert.ok(existsSync(open))
  assert.ok(!existsSync(inside))
  await done()
})
