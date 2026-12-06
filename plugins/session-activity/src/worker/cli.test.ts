import { assert, test } from 'orca/testing'
import { CliError, createCli, remoteCommand, runJson, sshAlias } from './cli'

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

test('gh with an environment runs over ssh at its alias; orca and local gh never do', async () => {
  const { calls, run } = runner(() => ({ ok: 1 }))
  const cli = createCli({ run, sshConfig: () => 'Host Contexory.devpod\n' })
  assert.deepEqual(await cli('gh', ['repo', 'view'], { environment: 'env_dev' }), { ok: 1 })
  const ssh = calls.find((c) => c.files[0] === 'ssh')!
  assert.deepEqual(ssh.args.slice(-3), ['--', 'Contexory.devpod', "'gh' 'repo' 'view'"])
  assert.ok(ssh.args.includes('BatchMode=yes'))
  await cli('gh', ['repo', 'view'])
  await cli('orca', ['run-list'], { environment: 'env_dev' })
  assert.deepEqual(calls.slice(-2).map((c) => c.files[0]), ['gh', 'orca'])
})

test('the ssh path keeps a rate limit, names the host on a failure, and never reads as a missing gh', async () => {
  let fail: CliError = new CliError('rate_limited', 'API rate limit exceeded')
  const { run } = runner(() => {
    throw fail
  })
  const cli = createCli({ run, sshConfig: () => '' })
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
  const cli = createCli({ run, sshConfig: () => '' })
  await assert.rejects(cli('gh', ['api'], { environment: 'env_dev' }), (e: unknown) => e instanceof CliError && /no saved environment env_dev/.test(e.message))
  envs = ENVS
  await cli('gh', ['api'], { environment: 'env_dev' })
  await cli('gh', ['api'], { environment: 'env_dev' })
  assert.deepEqual(calls, ['orca', 'orca', 'ssh', 'ssh'])
})
