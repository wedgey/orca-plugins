import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url))

describe('Claude machine hook', () => {
  it('rewrites scoped work offline without granting permission or dropping tool fields', () => {
    const home = mkdtempSync(join(os.tmpdir(), 'cq-claude-hook-'))
    try {
      const root = join(home, '.agents', 'command-queue')
      mkdirSync(root, { recursive: true })
      writeFileSync(join(root, 'config.json'), JSON.stringify({ profile: 'claude-macos' }))
      const env = { ...process.env, HOME: home, COMMAND_QUEUE_HOME: root, COMMAND_QUEUE_BROKER_URL: 'http://127.0.0.1:1', COMMAND_QUEUE_BROKER_TOKEN: 'offline', CI: '1' }
      const input = { tool_name: 'Bash', cwd: home, tool_input: { command: 'pnpm --filter app test', description: 'scoped tests', timeout: 120000, run_in_background: true } }
      const call = (payload: unknown) => spawnSync(process.execPath, [CLI, 'hook', 'claude'], { env, input: JSON.stringify(payload), encoding: 'utf8' })
      const first = call(input)
      assert.equal(first.status, 0, first.stderr)
      assert.notEqual(first.stdout, '', 'scoped work must be rewritten')
      const output = JSON.parse(first.stdout).hookSpecificOutput
      assert.equal(output.hookEventName, 'PreToolUse')
      assert.equal('permissionDecision' in output, false)
      assert.equal(output.updatedInput.description, 'scoped tests')
      assert.equal(output.updatedInput.timeout, 120000)
      assert.equal(output.updatedInput.run_in_background, true)
      assert.match(output.updatedInput.command, /command-queue.*run --queue=tests/)
      const second = call({ ...input, tool_input: output.updatedInput })
      assert.equal(second.status, 0, second.stderr)
      assert.equal(second.stdout, '', 'already queued work must not be wrapped again')
      const foreground = call({ ...input, tool_input: { command: 'while true; do sleep 2; done' } })
      assert.equal(foreground.status, 2, 'foreground polling guard remains active')
      const background = call({ ...input, tool_input: { command: 'while true; do sleep 2; done', run_in_background: true } })
      assert.equal(background.status, 0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('setup selects the laptop profile and installs only Claude while preserving existing policy', () => {
    const home = mkdtempSync(join(os.tmpdir(), 'cq-claude-setup-'))
    try {
      mkdirSync(join(home, '.claude'))
      const original = { permissions: { deny: ['Bash(rm *)'] }, hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'echo existing' }] }] } }
      const settings = join(home, '.claude', 'settings.json')
      writeFileSync(settings, JSON.stringify(original))
      const env = { ...process.env, HOME: home, COMMAND_QUEUE_HOME: join(home, '.agents', 'command-queue') }
      const call = () => spawnSync(process.execPath, [CLI, 'setup', 'claude-macos'], { env, encoding: 'utf8' })
      const result = call()
      assert.equal(result.status, 0, result.stderr)
      assert.equal(call().status, 0)
      const config = JSON.parse(readFileSync(join(home, '.agents', 'command-queue', 'config.json'), 'utf8'))
      assert.equal(config.profile, 'claude-macos')
      assert.equal(config.machineSlots, 1)
      const changed = JSON.parse(readFileSync(settings, 'utf8'))
      assert.deepEqual(changed.permissions, original.permissions)
      assert.deepEqual(changed.hooks.PreToolUse[0], original.hooks.PreToolUse[0])
      assert.equal(changed.hooks.PreToolUse.flatMap((g: { hooks: unknown[] }) => g.hooks).length, 2)
      assert.deepEqual(JSON.parse(readFileSync(join(home, '.agents', 'command-queue', 'backup', 'claude-original.json'), 'utf8')), original)
      assert.throws(() => readFileSync(join(home, '.codex', 'hooks.json')))
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('blocks rather than silently disabling the hook when canonical configuration is corrupted', () => {
    const home = mkdtempSync(join(os.tmpdir(), 'cq-claude-corrupt-'))
    try {
      const root = join(home, '.agents', 'command-queue')
      mkdirSync(root, { recursive: true })
      writeFileSync(join(root, 'config.json'), '{broken')
      const result = spawnSync(process.execPath, [CLI, 'hook', 'claude'], {
        env: { ...process.env, HOME: home }, encoding: 'utf8',
        input: JSON.stringify({ tool_name: 'Bash', cwd: home, tool_input: { command: 'pnpm test' } }),
      })
      assert.equal(result.status, 2)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})
