import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { writeLocalTicket } from '../src/core/local-queue.ts'
import { queueDir } from '../src/core/paths.ts'
import { computeCpuPctDelta } from '../src/core/system.ts'
import activate, { deactivate } from '../src/worker/main.ts'

describe('Orca worker lifecycle, hooks, and RPC handlers', () => {
  it('injects host env on agent.launch.before, guards agent.tool.before, and toggles hostScope', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-worker-'))
    const prevHome = process.env.COMMAND_QUEUE_HOME
    const prevDir = process.env.COMMAND_QUEUE_DIR
    const prevUserHome = process.env.HOME
    const prevOrcaCli = process.env.ORCA_CLI
    const prevOrcaCmd = process.env.ORCA_CMD
    process.env.HOME = tmp
    process.env.COMMAND_QUEUE_HOME = join(tmp, 'hq')
    process.env.COMMAND_QUEUE_DIR = join(tmp, 'state')
    process.env.ORCA_CLI = join(tmp, 'missing-orca')
    // Without this, the worker asks the Orca of the machine that runs the test.
    process.env.ORCA_CMD = join(tmp, 'orca')
    writeFileSync(process.env.ORCA_CMD, '#!/bin/sh\nexit 1\n', { mode: 0o755 })

    const settingsStore: Record<string, unknown> = { hostScope: 'per-host', autoRewriteClaude: false }
    const hooks = new Map<string, (event: unknown, next: (e?: unknown) => unknown) => unknown>()
    const rpc = new Map<string, (input: unknown, ctx: unknown) => unknown>()
    const commands = new Map<string, (args: unknown, ctx: unknown) => unknown>()
    const events = new Map<string, (payload: unknown) => void>()
    const panelPosts: { event: string; payload: unknown }[] = []
    const statusUpdates: { text?: string; tooltip?: string; tone?: string }[] = []

    const fakeOrca = {
      api: { major: 1, minor: 4 },
      commands: {
        register(id: string, fn: (args: unknown, ctx: unknown) => unknown) {
          commands.set(id, fn)
          return { dispose() {} }
        },
      },
      events: {
        on(name: string, fn: (payload: unknown) => void) {
          events.set(name, fn)
          return { dispose() {} }
        },
      },
      hooks: {
        on(name: string, fn: (event: unknown, next: (e?: unknown) => unknown) => unknown) {
          hooks.set(name, fn)
          return { dispose() {} }
        },
      },
      host: {
        has: (method: string) => method === 'workspace.list' || method === 'statusBar.update',
        async call(method: string, params?: unknown) {
          if (method === 'workspace.list') {
            return {
              workspaces: [
                { id: 'ws-local', kind: 'worktree', name: 'app-main', path: '/local/app', branch: 'main', hostId: 'local' },
                { id: 'ws-main', kind: 'worktree', name: 'main', project: 'shop-api', path: '/local/shop-api', branch: 'main', hostId: 'local' },
                { id: 'ws-far', kind: 'worktree', name: 'far', path: '/srv/far', branch: 'main', hostId: 'runtime:far' },
                { id: 'ws-ssh', kind: 'worktree', name: 'api-box', path: '/srv/api', branch: 'feat/queue', hostId: 'ssh:devbox' },
              ],
              truncated: false,
            }
          }
          if (method === 'statusBar.update') {
            statusUpdates.push(params as { text?: string; tooltip?: string; tone?: string })
            return { ok: true }
          }
          return {}
        },
      },
      panels: {
        handle(name: string, fn: (input: unknown, ctx: unknown) => unknown) {
          // Orca refuses an answer that holds `undefined` anywhere.
          const plain = (value: unknown, at = name): unknown => {
            assert.notEqual(value, undefined, at)
            if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) plain(v, `${at}.${k}`)
            return value
          }
          rpc.set(name, (input, ctx) => {
            const answer = fn(input, ctx)
            return answer instanceof Promise ? answer.then((v) => plain(v)) : plain(answer)
          })
          return { dispose() {} }
        },
        post(event: string, payload: unknown) {
          panelPosts.push({ event, payload })
        },
      },
      storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [], onDidChange: () => ({ dispose() {} }) },
      settings: {
        get: async () => ({ ...settingsStore }),
        set: async (k: string, v: unknown) => {
          settingsStore[k] = v
        },
        onDidChange: () => ({ dispose() {} }),
      },
      secrets: { get: async () => null, set: async () => {}, delete: async () => {}, protection: async () => 'unavailable' },
      grantedCapabilities: ['storage:own', 'settings:own', 'workspace:read', 'agent:read'],
      log() {},
    } as unknown as OrcaWorkerApi

    try {
      await activate(fakeOrca)

      // Register an SSH host so agent.launch.before uses its remotePort
      const saveHost = rpc.get('ssh.save')!
      await saveHost(
        {
          host: { id: 'ssh:devbox', name: 'devbox', sshTarget: 'devbox', remotePort: 48123, enabled: false },
        },
        {},
      )

      // agent.launch.before injects local broker URL for local workspaces and remotePort URL for SSH workspaces
      const launchHook = hooks.get('agent.launch.before')!
      const localRes = launchHook(
        { agent: 'claude', workspaceId: 'ws-local', workspaceKind: 'worktree', command: 'claude', env: {} },
        (e) => ({ passed: e }),
      ) as { passed: { env: Record<string, string> } }
      assert.equal(localRes.passed.env.COMMAND_QUEUE_HOST_ID, 'local')
      assert.match(localRes.passed.env.COMMAND_QUEUE_BROKER_URL ?? '', /^http:\/\/127\.0\.0\.1:\d+$/)

      const sshRes = launchHook(
        { agent: 'claude', workspaceId: 'ws-ssh', workspaceKind: 'worktree', command: 'claude', env: {} },
        (e) => ({ passed: e }),
      ) as { passed: { env: Record<string, string> } }
      assert.equal(sshRes.passed.env.COMMAND_QUEUE_HOST_ID, 'ssh:devbox')
      assert.equal(sshRes.passed.env.COMMAND_QUEUE_BROKER_URL, 'http://127.0.0.1:48123')

      // A paired server reaches this computer only by its own broker.json
      const farRes = launchHook(
        { agent: 'claude', workspaceId: 'ws-far', workspaceKind: 'worktree', command: 'claude', env: {} },
        (e) => ({ passed: e }),
      ) as { passed: { env: Record<string, string> } }
      assert.deepEqual(farRes.passed.env, { COMMAND_QUEUE_WORKSPACE_ID: 'ws-far' })

      // Direct-mode SSH host injects directUrl instead of loopback tunnel URL
      await saveHost(
        {
          host: {
            id: 'ssh:devbox',
            name: 'devbox',
            sshTarget: 'devbox',
            remotePort: 0,
            connectionMode: 'auto',
            directUrl: 'http://host.docker.internal:47830',
            enabled: true,
          },
        },
        {},
      )
      const directRes = launchHook(
        { agent: 'claude', workspaceId: 'ws-ssh', workspaceKind: 'worktree', command: 'claude', env: {} },
        (e) => ({ passed: e }),
      ) as { passed: { env: Record<string, string> } }
      assert.equal(directRes.passed.env.COMMAND_QUEUE_BROKER_URL, 'http://host.docker.internal:47830')

      // state.refresh returns strictly JSON-valid values (no explicit undefined keys on direct hosts)
      const refresh = rpc.get('state.refresh')!
      const refreshed = (await refresh(undefined, {})) as Record<string, unknown>
      const hasUndefined = (val: unknown): boolean => {
        if (val === undefined) return true
        if (Array.isArray(val)) return val.some(hasUndefined)
        if (val && typeof val === 'object') return Object.values(val).some(hasUndefined)
        return false
      }
      assert.equal(hasUndefined(refreshed), false)

      // agent.tool.before denies bare heavy commands when autoRewriteClaude is false
      const toolHook = hooks.get('agent.tool.before')!
      const denied = toolHook(
        { agent: 'claude', workspaceId: 'ws-local', tool: 'Bash', input: { command: 'pnpm test' } },
        (e) => ({ passed: e }),
      ) as { deny?: string }
      assert.ok(denied.deny && denied.deny.includes('command-queue'))

      // Switching scope via panel RPC updates state and status bar
      const scopeSet = rpc.get('scope.set')!
      const toggled = (await scopeSet({ hostScope: 'shared' }, {})) as { ok: boolean; state: { config: { hostScope: string } } }
      assert.equal(toggled.ok, true)
      assert.equal(toggled.state.config.hostScope, 'shared')
      assert.ok(statusUpdates.length >= 2)

      // Enabling autoRewriteClaude rewrites input.command in place
      const configSave = rpc.get('config.save')!
      await configSave(
        {
          hostScope: 'shared',
          minFreeMb: 4096,
          stallMinutes: 5,
          timeoutMinutes: 0,
          autoRewriteClaude: true,
          brokerBind: '127.0.0.1',
          brokerPort: 0,
        },
        {},
      )
      const rewritten = toolHook(
        { agent: 'claude', workspaceId: 'ws-local', tool: 'Bash', input: { command: 'pnpm test' } },
        (e) => ({ passed: e }),
      ) as { passed?: { input?: { command?: string } } }
      assert.match(rewritten.passed?.input?.command ?? '', /command-queue.*run --queue=tests/)

      // Dynamic lane RPC routes custom commands to a completely separate lane immediately
      const laneSave = rpc.get('lane.save')!
      await laneSave(
        { lane: { id: 'db-migrate', slots: 1, commands: ['pnpm db:migrate'] } },
        {},
      )
      const dbRewritten = toolHook(
        { agent: 'claude', workspaceId: 'ws-local', tool: 'Bash', input: { command: 'pnpm db:migrate --force' } },
        (e) => ({ passed: e }),
      ) as { passed?: { input?: { command?: string } } }
      assert.match(dbRewritten.passed?.input?.command ?? '', /command-queue.*run --queue=db-migrate/)

      // Host group RPC saves a group and assigns hosts cleanly
      const groupSave = rpc.get('group.save')!
      const grpRes = (await groupSave(
        { group: { id: 'staging-db', name: 'Staging DB', hostIds: ['local', 'ssh:devbox'] } },
        {},
      )) as { ok: boolean; state: { config: { hostGroups: { id: string; hostIds: string[] }[] } } }
      assert.equal(grpRes.ok, true)
      assert.deepEqual(grpRes.state.config.hostGroups[0]?.hostIds, ['local', 'ssh:devbox'])

      // priority.set gives a workspace priority; a removed workspace loses it
      const prioritySet = rpc.get('priority.set')!
      type PriorityState = {
        workspaces: { id: string; name: string; project: string | null }[]
        capacity: { slotsTotal: number }
        config: { priorityWorkspaces: { id: string; name: string }[] }
        note: string | null
      }
      await prioritySet({ workspaceId: 'ws-local', prioritized: true }, {})
      await prioritySet({ workspaceId: 'ws-ssh', prioritized: true }, {})
      const set = (await prioritySet({ workspaceId: 'ws-ssh', prioritized: true }, {})) as { ok: boolean; state: PriorityState }
      assert.equal(set.ok, true)
      assert.deepEqual(set.state.config.priorityWorkspaces, [{ id: 'ws-local', name: 'app-main' }, { id: 'ws-ssh', name: 'api-box' }])
      assert.deepEqual(
        set.state.workspaces.map((w) => [w.id, w.name, w.project]),
        [['ws-local', 'app-main', null], ['ws-main', 'shop-api main', 'shop-api'], ['ws-far', 'far', null], ['ws-ssh', 'api-box', null]],
      )
      assert.ok(set.state.capacity.slotsTotal >= 1)
      assert.equal(((await prioritySet({ workspaceId: 'nope', prioritized: true }, {})) as { ok: boolean }).ok, false)
      events.get('workspace.changed')!({ workspaceId: 'ws-ssh', workspaceListId: 'ws-ssh', kind: 'worktree', path: '/srv/api' })
      const same = (await prioritySet({ workspaceId: 'ws-local', prioritized: true }, {})) as { state: PriorityState }
      assert.deepEqual(same.state.config.priorityWorkspaces.map((p) => p.id), ['ws-ssh', 'ws-local'])
      events.get('workspace.removed')!({ workspaceId: 'other-id', workspaceListId: 'ws-ssh', kind: 'worktree', path: '/srv/api' })
      const unset = (await prioritySet({ workspaceId: 'ws-local', prioritized: false }, {})) as { state: PriorityState }
      assert.deepEqual(unset.state.config.priorityWorkspaces, [])
      const cancelled = (await rpc.get('queue.cancel')!({ ticket: 'gone', source: 'broker' }, {})) as { ok: boolean; message?: string }
      assert.equal(cancelled.ok, false)
      await prioritySet({ workspaceId: 'ws-main', prioritized: true }, {})
      events.get('workspace.removed')!({ workspaceId: 'ws-main', kind: 'worktree', path: '/local/shop-api' })
      const none = (await prioritySet({ workspaceId: 'ws-local', prioritized: false }, {})) as { state: PriorityState }
      assert.deepEqual(none.state.config.priorityWorkspaces, [])

      // A notice belongs to the action before: these three actions clear it
      for (const [method, input] of [
        ['priority.set', { workspaceId: 'ws-local', prioritized: false }],
        ['queue.move', { ticket: 'gone', where: 'up', source: 'broker' }],
        ['queue.cancel', { ticket: 'gone', source: 'broker' }],
      ] as const) {
        const noted = (await scopeSet({ hostScope: 'shared' }, {})) as { state: PriorityState }
        assert.ok(noted.state.note)
        const after = (await rpc.get(method)!(input, {})) as { state: PriorityState }
        assert.equal(after.state.note, null, method)
      }

      // queue.cancel for a run in the local file queue ends the command that waits
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      try {
        const exited = new Promise((resolve) => child.once('exit', resolve))
        const dir = queueDir(join(tmp, 'state'), 'tests')
        const ticket = `normal-1000-${child.pid}`
        writeLocalTicket(dir, join(dir, 'tickets', `${ticket}.json`), {
          pid: child.pid!, startTime: null, cwd: '/a', command: 'run-a', priority: 'normal', slots: 1, createdAt: 1000,
        })
        const moved = (await rpc.get('queue.move')!({ ticket, where: 'up', source: 'local-file' }, {})) as { ok: boolean }
        assert.equal(moved.ok, true)
        const ended = (await rpc.get('queue.cancel')!({ ticket, source: 'local-file' }, {})) as { ok: boolean }
        assert.equal(ended.ok, true)
        await exited
      } finally {
        child.kill('SIGKILL')
      }

      // ssh.discover discovers ssh:* hosts from Orca IPC (workspace.list) even when CLI has no SSH targets
      const sshRemove = rpc.get('ssh.remove')!
      await sshRemove({ hostId: 'ssh:devbox' }, {})
      const sshDiscover = rpc.get('ssh.discover')!
      const discRes = (await sshDiscover(undefined, {})) as {
        ok: boolean
        state: { config: { sshHosts: { id: string; name: string }[] } }
      }
      assert.equal(discRes.ok, true)
      assert.ok(discRes.state.config.sshHosts.some((h) => h.id === 'ssh:devbox'))

      // hooks.install supports targeting local only and validates unknown SSH targets
      const hooksInstall = rpc.get('hooks.install')!
      const localInstall = (await hooksInstall({ agent: 'antigravity', target: 'local' }, {})) as {
        ok: boolean
        state: { install: { hooks: { agent: string; installed: boolean }[] } }
      }
      assert.equal(localInstall.ok, true)
      assert.equal(localInstall.state.install.hooks.find((h) => h.agent === 'antigravity')?.installed, true)

      const hooksRemove = rpc.get('hooks.remove')!
      const localRemove = (await hooksRemove({ agent: 'antigravity', target: 'local' }, {})) as {
        ok: boolean
        state: { install: { hooks: { agent: string; installed: boolean }[] } }
      }
      assert.equal(localRemove.ok, true)
      assert.equal(localRemove.state.install.hooks.find((h) => h.agent === 'antigravity')?.installed, false)

      const badTarget = (await hooksInstall({ agent: 'antigravity', target: 'ssh:missing' }, {})) as { ok: boolean }
      assert.equal(badTarget.ok, false)

      const sshEnable = rpc.get('ssh.enable')!
      const badEnable = (await sshEnable({ hostId: 'ssh:missing' }, {})) as { ok: boolean }
      assert.equal(badEnable.ok, false)

      // Status bar includes live CPU%/memory/lanes telemetry and command-queue.open focuses Queue (+ opens via CLI if installed)
      assert.equal(computeCpuPctDelta({ busy: 100, total: 1000 }, { busy: 135, total: 1100 }), 35)
      assert.equal(computeCpuPctDelta({ busy: 100, total: 1000 }, { busy: 100, total: 1000 }), null)

      const lastBar = statusUpdates.at(-1)
      assert.match(lastBar?.text ?? '', /^Queue idle · (\d+% CPU|load \d+\.\d+\/\d+)/)
      assert.match(lastBar?.tooltip ?? '', /Command Queue · Idle/)
      assert.match(lastBar?.tooltip ?? '', /Lanes:/)
      const openCmd = commands.get('command-queue.open')!
      assert.ok(openCmd)

      // Path 1: No Orca CLI installed -> refreshes metrics, sets focusTab='queue', returns rich summary
      const nativeSummary = (await openCmd(undefined, { signal: new AbortController().signal })) as string
      assert.match(nativeSummary, /Command Queue.*(\d+% CPU|load \d+\.\d+\/\d+)/)
      assert.ok(panelPosts.some((p) => p.event === 'panel.focus' && (p.payload as { tab?: string })?.tab === 'queue'))
      const stateGet = rpc.get('state.get')!
      const mountedState = (await stateGet(undefined, {})) as { focusTab?: string | null }
      assert.equal(mountedState.focusTab, 'queue')

      // Path 2: When Orca CLI is installed -> calls `orca plugin open <key> --panel queue`
      const fakeOrcaLog = join(tmp, 'orca-calls.log')
      const fakeOrcaBin = join(tmp, 'fake-orca.sh')
      writeFileSync(
        fakeOrcaBin,
        `#!/usr/bin/env sh
echo "$@" >> "${fakeOrcaLog}"
if [ "$1" = "plugin" ] && [ "$2" = "list" ]; then
  echo '{"ok":true,"result":{"plugins":[{"id":"command-queue","key":"dev.command-queue"}]}}'
fi
exit 0
`,
      )
      chmodSync(fakeOrcaBin, 0o755)
      process.env.ORCA_CLI = fakeOrcaBin
      await openCmd(undefined, { signal: new AbortController().signal })
      const orcaCalls = readFileSync(fakeOrcaLog, 'utf8')
      assert.match(orcaCalls, /plugin list --json/)
      assert.match(orcaCalls, /plugin open dev\.command-queue --panel queue/)
    } finally {
      await deactivate()
      if (prevOrcaCli === undefined) delete process.env.ORCA_CLI
      else process.env.ORCA_CLI = prevOrcaCli
      if (prevOrcaCmd === undefined) delete process.env.ORCA_CMD
      else process.env.ORCA_CMD = prevOrcaCmd
      if (prevUserHome === undefined) delete process.env.HOME
      else process.env.HOME = prevUserHome
      if (prevHome === undefined) delete process.env.COMMAND_QUEUE_HOME
      else process.env.COMMAND_QUEUE_HOME = prevHome
      if (prevDir === undefined) delete process.env.COMMAND_QUEUE_DIR
      else process.env.COMMAND_QUEUE_DIR = prevDir
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
