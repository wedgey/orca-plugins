import { assert, test } from 'orca/testing'
import { CliError, remoteCommand, runJson, sshAlias } from './cli'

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
})
