#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { createBrokerClient, resolveBrokerInfo } from '../core/broker-client.ts'
import { findUnqueuedHeavy, queuedForm, triage } from '../core/classify.ts'
import { decideClaudeMachineCommand } from '../core/claude-machine-hook.ts'
import { applyConfigEntries, loadEffectiveQueueRules, readActiveConfig, readConfig, writeConfig } from '../core/config.ts'
import { ALL_HOOK_AGENTS, installHook, inspectHook, removeHook } from '../core/hooks.ts'
import { installLauncher, launcherPath } from '../core/launcher.ts'
import {
  findLocalDuplicate,
  isLocalQueueFull,
  moveLocalTicket,
  snapshotLocalQueues,
  stopLocalSlot,
} from '../core/local-queue.ts'
import { HOME_ENV, STATE_DIR_ENV, resolvePaths, validQueueName } from '../core/paths.ts'
import { runQueuedCommand } from '../core/runner.ts'
import { moveMachineTicket, reopenMachineGate } from '../core/machine-gate.ts'
import { snapshotMachineQueues, stopMachineSlot } from '../core/machine-status.ts'
import { readMachineMetrics } from '../core/system.ts'
import type { FullStatusSnapshot, MoveDirection, Priority } from '../core/types.ts'

const USAGE = `command-queue <command>

Commands:
  run [--queue=<name>] [--slots=<n>] [--priority=gate|normal] [--timeout=<min>] -- <command...>
  status [--json]
  stop <queue> <slot> [--host=<hostId>]
  move <ticket> top|up|down
  hook <claude|codex|antigravity>
  lane list | set <id> [--slots=<n>] | rm <id> | add-cmd <id> <command> | rm-cmd <id> <command>
  group list | set <id> <name> <hostId,...> | rm <id>
  config get | set key=value ...
  setup claude-macos
  install-hooks | uninstall-hooks
  doctor
`

function activePaths(env: NodeJS.ProcessEnv) {
  readActiveConfig(env) // Validate canonical configuration before honoring legacy overrides.
  const canonical = resolvePaths({ ...env, [HOME_ENV]: undefined, [STATE_DIR_ENV]: undefined })
  return readConfig(canonical.config).profile === 'claude-macos' ? canonical : resolvePaths(env)
}

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

type HookInput = {
  tool_name?: string
  tool_input?: { command?: unknown; cmd?: unknown; run_in_background?: boolean }
  toolCall?: {
    name?: string
    args?: { CommandLine?: unknown; WaitMsBeforeAsync?: unknown; IsDaemon?: unknown }
  }
  cwd?: string
  command?: unknown
  cmd?: unknown
}

function extractCommand(input: HookInput): { command: string | null; powershell: boolean; background: boolean } {
  // Antigravity PreToolUse payload: { toolCall: { name: "run_command", args: { CommandLine, WaitMsBeforeAsync, IsDaemon } } }
  if (input?.toolCall) {
    if (input.toolCall.name && input.toolCall.name !== 'run_command') {
      return { command: null, powershell: false, background: false }
    }
    const args = input.toolCall.args
    const cmd = typeof args?.CommandLine === 'string' ? args.CommandLine : null
    const bg =
      args?.IsDaemon === true ||
      (typeof args?.WaitMsBeforeAsync === 'number' && args.WaitMsBeforeAsync <= 500)
    return { command: cmd, powershell: false, background: bg }
  }

  const tool = input?.tool_name ?? ''
  if (tool && !/^(?:functions\.)?(?:Bash|PowerShell|exec_command|shell|shell_command)$/i.test(tool)) {
    return { command: null, powershell: false, background: false }
  }
  const background = input?.tool_input?.run_in_background === true
  const raw = input?.tool_input?.command ?? input?.tool_input?.cmd ?? input?.command ?? input?.cmd
  const isPs = /^PowerShell$/i.test(tool)
  if (typeof raw === 'string') return { command: raw, powershell: isPs, background }
  if (Array.isArray(raw) && raw.every((x) => typeof x === 'string')) {
    const first = String(raw[0] ?? '').split(/[\\/]/).pop() ?? ''
    const ps = isPs || /^(?:powershell|pwsh)(?:\.exe)?$/i.test(first)
    const cmd = raw.length >= 3 && /^-(?:l?c|command)$/i.test(raw[1] ?? '') ? raw[2]! : raw.join(' ')
    return { command: cmd, powershell: ps, background }
  }
  return { command: null, powershell: isPs, background }
}

async function handleHook(agent: string, env: NodeJS.ProcessEnv): Promise<number> {
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'antigravity') {
    process.stderr.write(`usage: command-queue hook <claude|codex|antigravity>\n`)
    return 2
  }
  const emitPass = (): number => {
    // Antigravity PreToolUse requires empty stdout (exit 0) to pass through untouched;
    // emitting `{}` (missing `decision`) causes Antigravity to deny the tool call with an empty reason.
    return 0
  }
  let input: HookInput
  try {
    input = JSON.parse(readStdin()) as HookInput
  } catch {
    return emitPass()
  }
  const { command, powershell, background } = extractCommand(input)
  if (!command) return emitPass()
  const cwd = input.cwd || process.cwd()
  const paths = activePaths(env)
  const launcher = launcherPath(paths.binDir).replace(/\\/g, '/')
  const usePs = powershell || (agent === 'codex' && process.platform === 'win32')

  const emitDeny = (reason: string): number => {
    if (agent === 'claude') {
      process.stderr.write(`${reason}\n`)
      return 2
    }
    if (agent === 'antigravity') {
      process.stdout.write(`${JSON.stringify({ decision: 'deny', reason })}\n`)
      return 0
    }
    process.stdout.write(
      `${JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason,
        },
      })}\n`,
    )
    return 0
  }

  const emitRewrite = (wrappedCommand: string, suggest: string): number => {
    if (agent === 'antigravity') {
      process.stdout.write(
        `${JSON.stringify({
          decision: 'allow',
          overwrite: { CommandLine: wrappedCommand },
        })}\n`,
      )
      return 0
    }
    return emitDeny(suggest)
  }

  const config = readActiveConfig(env)
  if (agent === 'claude' && config.profile === 'claude-macos') {
    const decision = decideClaudeMachineCommand({ command, cwd, config, env, launcher, background })
    if ('deny' in decision) return emitDeny(decision.deny)
    if ('command' in decision) {
      process.stdout.write(`${JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          updatedInput: { ...input.tool_input, command: decision.command },
        },
      })}\n`)
    }
    return 0
  }

  // Ask the broker first when reachable (knows cross-host shared/grouped queue state & live dynamic lanes)
  const brokerInfo = resolveBrokerInfo(paths.broker, env)
  if (brokerInfo) {
    const res = await createBrokerClient(brokerInfo).decide({
      command,
      background,
      cwd,
      launcher,
      powershell: usePs,
      env: {
        CI: env.CI,
        COMMAND_QUEUE_HOOKS: env.COMMAND_QUEUE_HOOKS,
      },
    })
    if (res.ok) {
      if (res.data.deny) return emitDeny(res.data.deny)
      if (res.data.command && res.data.autoRewrite && agent === 'antigravity') {
        return emitRewrite(res.data.command, res.data.suggest ?? res.data.command)
      }
      if (res.data.suggest) return emitDeny(res.data.suggest)
      return emitPass()
    }
  }

  // Local offline decision
  const rules = loadEffectiveQueueRules(cwd, env, config)
  const triaged = triage(command, background, env, rules)
  if ('deny' in triaged) return emitDeny(triaged.deny)
  if ('pass' in triaged) return emitPass()

  const heavy = findUnqueuedHeavy(command, rules)
  if (!heavy) return emitPass()

  const dir = `${paths.stateDir}/v1/${heavy.queue}`
  const dupe = findLocalDuplicate(dir, { command, cwd })
  if (dupe) {
    const where = dupe.where === 'running' ? `already running in slot ${dupe.slot}` : `already waiting at #${dupe.rank + 1}`
    return emitDeny(`[command-queue] not starting it twice: "${command.slice(0, 80)}" is ${where} from ${cwd}.`)
  }
  if (!background) {
    const check = isLocalQueueFull({ stateDir: paths.stateDir, queue: heavy.queue, config, env })
    if (check.full) {
      return emitDeny(
        `[command-queue] the ${heavy.queue} queue is full (${check.holders.length}/${check.slots}). Run this heavy command in the background instead.`,
      )
    }
  }
  const wrapped = queuedForm(command, heavy.queue, launcher, { powershell: usePs })
  const suggest = `"${heavy.segment}" is a heavy command. Run it through the queue:\n${wrapped}`
  if (config.autoRewriteClaude && agent === 'antigravity') return emitRewrite(wrapped, suggest)
  return emitDeny(suggest)
}

function parseRunFlags(args: string[]): {
  queue: string
  slots?: number
  priority: Priority
  timeoutMs: number
  command: string[]
  error?: string
} {
  let queue = 'default'
  let slots: number | undefined
  let priority: Priority = 'normal'
  let timeoutMs = Number.POSITIVE_INFINITY
  let i = 0
  for (; i < args.length && args[i] !== '--'; i += 1) {
    const arg = args[i]!
    const m = /^--([a-z]+)=(.*)$/.exec(arg)
    if (!m) return { queue, priority, timeoutMs, command: [], error: `unknown option ${arg}` }
    const [, k, v] = m
    if (k === 'queue') {
      if (!validQueueName(v!)) return { queue, priority, timeoutMs, command: [], error: `invalid queue name ${v}` }
      queue = v!
    } else if (k === 'slots') {
      const n = Number.parseInt(v!, 10)
      if (!Number.isFinite(n) || n <= 0) return { queue, priority, timeoutMs, command: [], error: `invalid --slots=${v}` }
      slots = n
    } else if (k === 'priority') {
      if (v !== 'gate' && v !== 'normal') return { queue, priority, timeoutMs, command: [], error: `priority must be gate or normal` }
      priority = v
    } else if (k === 'timeout') {
      const mins = Number.parseFloat(v!)
      if (!Number.isFinite(mins) || mins < 0) return { queue, priority, timeoutMs, command: [], error: `invalid --timeout=${v}` }
      timeoutMs = mins > 0 ? mins * 60_000 : Number.POSITIVE_INFINITY
    } else {
      return { queue, priority, timeoutMs, command: [], error: `unknown option ${arg}` }
    }
  }
  return { queue, slots, priority, timeoutMs, command: args.slice(i + 1) }
}

function formatStatusText(status: FullStatusSnapshot): string {
  const lines: string[] = [
    `scope: ${status.hostScope} | hosts: ${status.hosts.length} | load: ${status.machine.load1.toFixed(2)}/${status.machine.cores}`,
  ]
  if (status.queues.length === 0) {
    lines.push('no active queues')
    return `${lines.join('\n')}\n`
  }
  for (const q of status.queues) {
    const title = q.poolKind === 'all' ? `${q.queue} (all hosts)` : `${q.poolName} · ${q.queue}`
    lines.push(`${title}: ${q.holders.length}/${q.slots} running, ${q.waiters.length} waiting`)
    for (const h of q.holders) {
      const pct = h.output?.pct !== null && h.output?.pct !== undefined ? ` ${h.output.pct}%` : ''
      const stall = h.stalled ? ' [STALLED]' : ''
      lines.push(`  slot ${h.slot} [${h.hostName}] ${h.state}${pct}${stall}: ${h.command ?? '?'}`)
    }
    for (const w of q.waiters) {
      lines.push(`  #${w.rank + 1} [${w.hostName}] ${w.priority}: ${w.command ?? '?'}`)
    }
  }
  return `${lines.join('\n')}\n`
}

export async function runCli(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [sub, ...rest] = argv
  const paths = activePaths(env)
  if (sub === 'setup') {
    if (rest.length !== 1 || rest[0] !== 'claude-macos' || process.platform !== 'darwin') {
      process.stderr.write('Usage on macOS: command-queue setup claude-macos\n')
      return 2
    }
    // Explicit setup is the only command here that changes the user's Claude hook.
    const canonical = resolvePaths({ ...env, [HOME_ENV]: undefined, [STATE_DIR_ENV]: undefined })
    if (!reopenMachineGate(canonical.machineStateDir)) {
      process.stderr.write('Finish or stop queued work before setting up the machine profile.\n')
      return 1
    }
    const config = writeConfig(canonical.config, { ...readConfig(canonical.config), profile: 'claude-macos' })
    const launcher = installLauncher(canonical, { cliPath: fileURLToPath(import.meta.url) })
    const hook = installHook(canonical, 'claude', launcher)
    if (!hook.installed || hook.error) {
      process.stderr.write(`${hook.error ?? 'Claude hook installation failed'}\n`)
      return 1
    }
    process.stdout.write(`${JSON.stringify({ ok: true, profile: config.profile, machineSlots: config.machineSlots, hook, launcher })}\n`)
    return 0
  }

  if (sub === 'run') {
    const parsed = parseRunFlags(rest)
    if (parsed.error) {
      process.stderr.write(`${parsed.error}\n${USAGE}`)
      return 2
    }
    const config = readActiveConfig(env)
    const timeoutMs =
      Number.isFinite(parsed.timeoutMs)
        ? parsed.timeoutMs
        : config.timeoutMinutes > 0
          ? config.timeoutMinutes * 60_000
          : Number.POSITIVE_INFINITY
    return runQueuedCommand({
      queue: parsed.queue,
      slots: parsed.slots,
      priority: parsed.priority,
      timeoutMs,
      command: parsed.command,
      env,
    })
  }

  if (sub === 'status') {
    const asJson = rest.includes('--json')
    const info = resolveBrokerInfo(paths.broker, env)
    let snap: FullStatusSnapshot | null = null
    if (info) {
      const res = await createBrokerClient(info).status(true)
      if (res.ok) snap = res.data
    }
    if (!snap) {
      const config = readConfig(paths.config)
      const machine = readMachineMetrics(env)
      snap = {
        protocol: 1,
        hostScope: config.hostScope,
        updatedAt: Date.now(),
        brokerUrl: null,
        machine,
        hosts: [
          {
            hostId: 'local',
            hostName: os.hostname(),
            platform: process.platform,
            kind: 'local',
            connected: true,
            lastSeenAt: Date.now(),
            machine,
          },
        ],
        queues: config.profile === 'claude-macos'
          ? snapshotMachineQueues({ stateDir: paths.machineStateDir, config, sampleCpu: true })
          : snapshotLocalQueues({ stateDir: paths.stateDir, config, env, sampleCpu: true }),
      }
    }
    process.stdout.write(asJson ? `${JSON.stringify(snap, null, 2)}\n` : formatStatusText(snap))
    return 0
  }

  if (sub === 'stop') {
    const queue = rest[0] ?? ''
    const slot = Number.parseInt(rest[1] ?? '', 10)
    const hostFlag = rest.find((a) => a.startsWith('--host='))?.slice('--host='.length)
    const info = resolveBrokerInfo(paths.broker, env)
    if (info) {
      const res = await createBrokerClient(info).stop({ queue, slot, hostId: hostFlag })
      if (res.ok && res.data.ok) {
        process.stdout.write(`${JSON.stringify(res.data)}\n`)
        return 0
      }
    }
    const config = readConfig(paths.config)
    const local = config.profile === 'claude-macos'
      ? stopMachineSlot(paths.machineStateDir, config, queue, slot)
      : stopLocalSlot(paths.stateDir, queue, slot)
    process.stdout.write(`${JSON.stringify(local)}\n`)
    return local.ok ? 0 : 1
  }

  if (sub === 'move') {
    const ticket = rest[0] ?? ''
    const where = rest[1] as MoveDirection
    const info = resolveBrokerInfo(paths.broker, env)
    if (info) {
      const res = await createBrokerClient(info).move(ticket, where)
      if (res.ok && res.data.ok) {
        process.stdout.write(`${JSON.stringify(res.data)}\n`)
        return 0
      }
    }
    const local = readConfig(paths.config).profile === 'claude-macos'
      ? moveMachineTicket(paths.machineStateDir, ticket, where)
      : moveLocalTicket(paths.stateDir, ticket, where)
    process.stdout.write(`${JSON.stringify(local)}\n`)
    return local.ok ? 0 : 1
  }

  if (sub === 'hook') {
    return handleHook(rest[0] ?? '', env)
  }

  if (sub === 'lane') {
    const action = rest[0] ?? 'list'
    const current = readConfig(paths.config)
    if (action === 'list') {
      process.stdout.write(`${JSON.stringify({ lanes: current.lanes, lightCommands: current.lightCommands }, null, 2)}\n`)
      return 0
    }
    if (action === 'set') {
      const id = rest[1] ?? ''
      if (!validQueueName(id)) {
        process.stderr.write(`invalid lane id: ${id}\n`)
        return 2
      }
      const slotsFlag = rest.find((a) => a.startsWith('--slots='))?.slice('--slots='.length)
      const slots = slotsFlag ? Number.parseInt(slotsFlag, 10) : undefined
      const existing = current.lanes.find((l) => l.id === id)
      const nextLanes = existing
        ? current.lanes.map((l) => (l.id === id ? { ...l, slots: slots && slots > 0 ? slots : l.slots } : l))
        : [...current.lanes, { id, slots: slots && slots > 0 ? slots : 1, commands: [] }]
      const saved = writeConfig(paths.config, { ...current, lanes: nextLanes })
      process.stdout.write(`${JSON.stringify(saved.lanes, null, 2)}\n`)
      return 0
    }
    if (action === 'rm') {
      const id = rest[1] ?? ''
      const saved = writeConfig(paths.config, { ...current, lanes: current.lanes.filter((l) => l.id !== id) })
      process.stdout.write(`${JSON.stringify(saved.lanes, null, 2)}\n`)
      return 0
    }
    if (action === 'add-cmd' || action === 'rm-cmd') {
      const id = rest[1] ?? ''
      const cmd = rest.slice(2).join(' ').trim()
      if (!validQueueName(id) || !cmd) {
        process.stderr.write(`usage: command-queue lane ${action} <lane-id> <command>\n`)
        return 2
      }
      const exists = current.lanes.some((l) => l.id === id)
      const lanes = exists
        ? current.lanes.map((l) =>
            l.id !== id
              ? l
              : {
                  ...l,
                  commands: action === 'add-cmd' ? [...l.commands, cmd] : l.commands.filter((c) => c !== cmd),
                },
          )
        : action === 'add-cmd'
          ? [...current.lanes, { id, slots: 1, commands: [cmd] }]
          : current.lanes
      const saved = writeConfig(paths.config, { ...current, lanes })
      process.stdout.write(`${JSON.stringify(saved.lanes, null, 2)}\n`)
      return 0
    }
    process.stderr.write(USAGE)
    return 2
  }

  if (sub === 'group') {
    const action = rest[0] ?? 'list'
    const current = readConfig(paths.config)
    if (action === 'list') {
      process.stdout.write(`${JSON.stringify({ hostScope: current.hostScope, hostGroups: current.hostGroups }, null, 2)}\n`)
      return 0
    }
    if (action === 'set') {
      const id = rest[1] ?? ''
      const name = rest[2] ?? id
      const hostIds = (rest[3] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      if (!validQueueName(id)) {
        process.stderr.write(`invalid group id: ${id}\n`)
        return 2
      }
      const cleaned = current.hostGroups
        .filter((g) => g.id !== id)
        .map((g) => ({ ...g, hostIds: g.hostIds.filter((h) => !hostIds.includes(h)) }))
      cleaned.push({ id, name, hostIds })
      const saved = writeConfig(paths.config, { ...current, hostGroups: cleaned })
      process.stdout.write(`${JSON.stringify(saved.hostGroups, null, 2)}\n`)
      return 0
    }
    if (action === 'rm') {
      const id = rest[1] ?? ''
      const saved = writeConfig(paths.config, { ...current, hostGroups: current.hostGroups.filter((g) => g.id !== id) })
      process.stdout.write(`${JSON.stringify(saved.hostGroups, null, 2)}\n`)
      return 0
    }
    process.stderr.write(USAGE)
    return 2
  }

  if (sub === 'config') {
    const action = rest[0]
    const current = readConfig(paths.config)
    if (action === 'get' || !action) {
      process.stdout.write(`${JSON.stringify(current, null, 2)}\n`)
      return 0
    }
    if (action === 'set') {
      const entries: Record<string, string> = {}
      for (const pair of rest.slice(1)) {
        const eq = pair.indexOf('=')
        if (eq <= 0) {
          process.stderr.write(`invalid assignment ${pair} (expected key=value)\n`)
          return 2
        }
        entries[pair.slice(0, eq)] = pair.slice(eq + 1)
      }
      try {
        const next = applyConfigEntries(current, entries)
        writeConfig(paths.config, next)
        process.stdout.write(`${JSON.stringify(next, null, 2)}\n`)
        return 0
      } catch (err) {
        process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
        return 2
      }
    }
    process.stderr.write(`usage: command-queue config get | set key=value ...\n`)
    return 2
  }

  if (sub === 'install-hooks') {
    const launcher = launcherPath(paths.binDir)
    const requested = rest.filter((a): a is (typeof ALL_HOOK_AGENTS)[number] =>
      (ALL_HOOK_AGENTS as readonly string[]).includes(a),
    )
    const agents = requested.length > 0 ? requested : ALL_HOOK_AGENTS
    const hooks = agents.map((a) => installHook(paths, a, launcher))
    process.stdout.write(`${JSON.stringify({ ok: true, hooks })}\n`)
    return 0
  }

  if (sub === 'uninstall-hooks') {
    const requested = rest.filter((a): a is (typeof ALL_HOOK_AGENTS)[number] =>
      (ALL_HOOK_AGENTS as readonly string[]).includes(a),
    )
    const agents = requested.length > 0 ? requested : ALL_HOOK_AGENTS
    const hooks = agents.map((a) => removeHook(paths, a))
    process.stdout.write(`${JSON.stringify({ ok: true, hooks })}\n`)
    return 0
  }

  if (sub === 'inspect-hooks') {
    const launcher = launcherPath(paths.binDir)
    const hooks = ALL_HOOK_AGENTS.map((a) => inspectHook(paths.home, a, launcher))
    process.stdout.write(`${JSON.stringify({ ok: true, home: paths.home, hooks })}\n`)
    return 0
  }

  if (sub === 'doctor') {
    const info = resolveBrokerInfo(paths.broker, env)
    const brokerHealth = info ? await createBrokerClient(info).health(500) : null
    const launcher = launcherPath(paths.binDir)
    const report = {
      platform: process.platform,
      node: process.version,
      paths,
      config: readConfig(paths.config),
      broker: info ? { url: info.url, hostId: info.hostId, reachable: Boolean(brokerHealth?.ok) } : null,
      hooks: ALL_HOOK_AGENTS.map((a) => inspectHook(paths.home, a, launcher)),
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    return 0
  }

  process.stderr.write(USAGE)
  return 2
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  runCli(process.argv.slice(2)).then((code) => process.exit(code)).catch((error: unknown) => {
    process.stderr.write(`command-queue: ${error instanceof Error ? error.message : String(error)}\n`)
    // Claude treats exit 2 as a blocking hook error; exit 1 would silently permit the command.
    process.exit(process.argv[2] === 'hook' && process.argv[3] === 'claude' ? 2 : 1)
  })
}
