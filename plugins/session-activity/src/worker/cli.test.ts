import { assert, test } from 'orca/testing'
import { CliError, runJson } from './cli'

test('runJson says the folder is missing, not the CLI, when its folder is not on this computer', async () => {
  await assert.rejects(runJson(['gh'], ['--version'], '/no/such/dir'), (e: unknown) => e instanceof CliError && e.code === 'failed' && /\/no\/such\/dir/.test(e.message))
})
