/**
 * Unified queued command runner.
 *
 * 1. Tries the Orca plugin coordinator broker (works across local + SSH hosts in both `shared` and `per-host` modes).
 * 2. Falls back cleanly to the cross-platform local file queue when the broker is unavailable (offline / Orca closed).
 * 3. Streams stdout/stderr verbatim to the terminal while parsing live progress and reporting CPU/RSS + cancellation heartbeats.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { createBrokerClient, movedBroker, resolveBrokerInfo } from './broker-client.ts'
import { readConfig, readJsonSafe, resolveMinFreeMb, resolveSlots } from './config.ts'
import {
  claimableSlots,
  DUPLICATE_EXIT,
  findLocalDuplicate,
  isFreshTicket,
  isLocalSlotFree,
  listLocalHolders,
  listLocalTickets,
  MAX_BACKOFF_MS,
  MIN_BACKOFF_MS,
  orderTickets,
  releaseLocalSlot,
  TIMEOUT_EXIT,
  touchTicket,
  tryClaimLocalSlot,
  updateLocalHolder,
  writeLocalTicket,
} from './local-queue.ts'
import { createOutputTracker } from './output.ts'
import { queueDir, resolvePaths, validQueueName } from './paths.ts'
import { memoryAdmits, processStartTime, readMachineMetrics, sampleProcesses, sleepAsync, stopProcessTree } from './system.ts'
import type { OutputProgress, Priority, QueueConfig } from './types.ts'

export const HELD_ENV = 'COMMAND_QUEUE_HELD'
const NOTICE_INTERVAL_MS = 30_000
const HEARTBEAT_MS = 1000

export type RunOptions = {
  queue: string
  slots?: number
  priority: Priority
  timeoutMs: number
  command: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  log?: (line: string) => void
  config?: QueueConfig
  /** Optional override for heartbeat interval in tests. */
  heartbeatMs?: number
}

function exitCodeFrom(code: number | null, signal: NodeJS.Signals | null): number {
  if (signal) {
    const num = os.constants.signals[signal] ?? 0
    return 128 + num
  }
  return code ?? 1
}

function formatAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

function runDirect(command: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command[0]!, command.slice(1), { cwd, env, stdio: 'inherit' })
    child.on('error', () => resolve(127))
    child.on('exit', (code, signal) => resolve(exitCodeFrom(code, signal)))
  })
}

async function runTrackedChild(opts: {
  command: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  heartbeatMs: number
  onStart?: (childPid: number) => void
  onHeartbeat: (state: { output: OutputProgress; childPid: number | null }) => Promise<{ cancel: boolean }>
}): Promise<number> {
  const tracker = createOutputTracker()
  let child: ChildProcess | null = null
  let cancelled = false

  return new Promise<number>((resolve) => {
    child = spawn(opts.command[0]!, opts.command.slice(1), {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['inherit', 'pipe', 'pipe'],
    })

    const childPid = child.pid ?? null
    if (childPid) opts.onStart?.(childPid)

    const forward = (stream: 'stdout' | 'stderr', source: NodeJS.ReadableStream | null, target: NodeJS.WriteStream) => {
      if (!source) return
      let open = true
      const onError = () => {
        open = false
      }
      target.on('error', onError)
      source.on('data', (chunk: Buffer) => {
        tracker.receive(stream, chunk)
        if (open) {
          try {
            target.write(chunk)
          } catch {
            open = false
          }
        }
      })
      child?.once('close', () => target.off('error', onError))
    }

    forward('stdout', child.stdout, process.stdout)
    forward('stderr', child.stderr, process.stderr)

    const abortChild = () => {
      if (cancelled) return
      cancelled = true
      if (child?.pid) stopProcessTree(child.pid, 3000)
    }

    const onSigInt = () => abortChild()
    const onSigTerm = () => abortChild()
    process.on('SIGINT', onSigInt)
    process.on('SIGTERM', onSigTerm)

    let hbRunning = false
    const timer = setInterval(() => {
      if (hbRunning) return
      hbRunning = true
      void opts
        .onHeartbeat({ output: tracker.snapshot(), childPid })
        .then((res) => {
          if (res.cancel) abortChild()
        })
        .catch(() => undefined)
        .finally(() => {
          hbRunning = false
        })
    }, opts.heartbeatMs)

    const cleanup = () => {
      clearInterval(timer)
      process.off('SIGINT', onSigInt)
      process.off('SIGTERM', onSigTerm)
    }

    child.on('error', () => {
      cleanup()
      resolve(127)
    })
    child.on('exit', (code, signal) => {
      cleanup()
      resolve(exitCodeFrom(code, signal))
    })
  })
}

const BROKER_RESTART_MS = 20_000

async function runViaBroker(opts: RunOptions, config: QueueConfig, cwd: string, env: NodeJS.ProcessEnv, log: (m: string) => void): Promise<number | null> {
  const paths = resolvePaths(env)
  const info = resolveBrokerInfo(paths.broker, env)
  if (!info) return null
  let client = createBrokerClient(info)
  const follow = (): boolean => {
    // Back to the first address when the file has no other: one slow answer looks the same as a dead address.
    const next = movedBroker(client.info, paths.broker) ?? info
    if (next.url === client.info.url) return false
    client = createBrokerClient(next)
    return true
  }
  // A busy host is slow to answer, and the fallback queue is one that the panel cannot show.
  let health = await client.health(3000)
  if (!health.ok && follow()) health = await client.health(3000)
  if (!health.ok) return null

  const commandStr = opts.command.join(' ')
  const startedAt = Date.now()
  const workspaceId = env.ORCA_WORKTREE_ID?.trim() || env.COMMAND_QUEUE_WORKSPACE_ID?.trim() || undefined
  const enqueued = await client.enqueue({
    queue: opts.queue,
    priority: opts.priority,
    cwd,
    command: commandStr,
    pid: process.pid,
    slots: opts.slots,
    ...(workspaceId ? { workspaceId } : {}),
    machine: readMachineMetrics(env),
  })

  if (!enqueued.ok) {
    if (enqueued.status === 409 && enqueued.data && 'duplicate' in enqueued.data && enqueued.data.duplicate) {
      const dupe = enqueued.data.duplicate
      const where =
        dupe.where === 'running'
          ? `already running in slot ${dupe.slot} (${formatAge(dupe.ageMs)})`
          : `already waiting at #${dupe.rank + 1} (${formatAge(dupe.ageMs)})`
      log(`[command-queue] not starting it twice: "${commandStr.slice(0, 80)}" is ${where}, from ${cwd}.\n`)
      return DUPLICATE_EXIT
    }
    return null
  }

  let leaseId: string | null = null
  let slot = 0
  let ticket: string | null = null
  let lastNoticeMs = -NOTICE_INTERVAL_MS

  if (enqueued.data.ok && enqueued.data.state === 'granted') {
    leaseId = enqueued.data.leaseId
    slot = enqueued.data.slot
  } else if (enqueued.data.ok && enqueued.data.state === 'waiting') {
    ticket = enqueued.data.ticket
    const ac = new AbortController()
    const onStop = () => ac.abort()
    process.on('SIGINT', onStop)
    process.on('SIGTERM', onStop)
    try {
      let lostAt: number | null = null
      for (let attempt = 0; !ac.signal.aborted; attempt += 1) {
        const waitedMs = Date.now() - startedAt
        if (waitedMs >= opts.timeoutMs) {
          log(`[command-queue] queue full: gave up waiting for ${opts.queue} after ${Math.round(waitedMs / 1000)}s.\n`)
          return TIMEOUT_EXIT
        }
        const delay = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** Math.min(attempt, 4))
        await sleepAsync(Math.min(delay, opts.timeoutMs - waitedMs), ac.signal)
        if (ac.signal.aborted) break

        const polled = await client.poll(ticket, readMachineMetrics(env))
        if (!polled.ok) {
          // A plugin update restarts the broker, so give it time before the caller falls back to the local queue.
          if (polled.status === 0 || polled.status >= 500) {
            follow()
            lostAt ??= Date.now()
            if (Date.now() - lostAt < BROKER_RESTART_MS) continue
            return null
          }
          // The broker no longer knows this ticket: join the line again.
          if (polled.status === 404) return runViaBroker({ ...opts, timeoutMs: opts.timeoutMs - (Date.now() - startedAt) }, config, cwd, env, log)
          return 1
        }
        lostAt = null
        if (polled.data.state === 'cancelled') {
          log(`[command-queue] waiting ticket ${ticket} was cancelled.\n`)
          return 130
        }
        if (polled.data.state === 'granted') {
          leaseId = polled.data.leaseId
          slot = polled.data.slot
          ticket = null
          break
        }
        const nowWaited = Date.now() - startedAt
        if (nowWaited - lastNoticeMs >= NOTICE_INTERVAL_MS) {
          const who = polled.data.holders.map((h) => `${h.hostName} slot ${h.slot} (${formatAge(h.ageMs)})`).join(', ')
          log(
            `[command-queue] waiting for ${opts.queue} (${polled.data.hostScope}): ${polled.data.slots} slot(s) busy (${who}), you are #${polled.data.rank + 1} (${Math.round(nowWaited / 1000)}s).\n`,
          )
          lastNoticeMs = nowWaited
        }
      }
      if (ac.signal.aborted) return 130
    } finally {
      process.off('SIGINT', onStop)
      process.off('SIGTERM', onStop)
      if (ticket) await client.release({ ticket }).catch(() => undefined)
    }
  }

  if (!leaseId) return null

  const heldEnv: NodeJS.ProcessEnv = {
    ...env,
    [HELD_ENV]: `${opts.queue}:${slot}`,
  }

  try {
    return await runTrackedChild({
      command: opts.command,
      cwd,
      env: heldEnv,
      heartbeatMs: opts.heartbeatMs ?? HEARTBEAT_MS,
      onHeartbeat: async ({ output, childPid }) => {
        const sample = childPid ? sampleProcesses([childPid], 150).get(childPid) : undefined
        const hb = await client.heartbeat({
          leaseId: leaseId!,
          pid: childPid ?? process.pid,
          cpuPct: sample?.cpuPct ?? null,
          memKb: sample?.memKb ?? null,
          state: sample?.state === 'idle' || sample?.state === 'busy' ? sample.state : 'busy',
          output,
          machine: readMachineMetrics(env),
        })
        if (!hb.ok && hb.status === 0) follow()
        return { cancel: hb.ok && hb.data.cancelRequested }
      },
    })
  } finally {
    await client.release({ leaseId }).catch(() => undefined)
  }
}

async function runViaLocalQueue(opts: RunOptions, config: QueueConfig, cwd: string, env: NodeJS.ProcessEnv, log: (m: string) => void): Promise<number> {
  const paths = resolvePaths(env)
  const dir = queueDir(paths.stateDir, opts.queue)
  const { slots } = resolveSlots({ flag: opts.slots, queue: opts.queue, config, env })
  const minFreeMb = resolveMinFreeMb(config, env)
  const pid = process.pid
  const startTime = processStartTime(pid, env)
  const commandStr = opts.command.join(' ')
  const enqueuedAt = Date.now()
  const self = {
    pid,
    startTime,
    cwd,
    command: commandStr,
    priority: opts.priority,
    slots,
    createdAt: enqueuedAt,
    hostId: env.COMMAND_QUEUE_HOST_ID || 'local',
    hostName: env.COMMAND_QUEUE_HOST_NAME || os.hostname(),
  }
  const ticketFile = join(dir, 'tickets', `${opts.priority}-${enqueuedAt}-${pid}.json`)
  writeLocalTicket(dir, ticketFile, self)

  const dupe = findLocalDuplicate(dir, { command: commandStr, cwd }, { self: { pid, enqueuedAt } })
  if (dupe) {
    rmSync(ticketFile, { force: true })
    const where =
      dupe.where === 'running'
        ? `already running in slot ${dupe.slot} (${formatAge(dupe.ageMs)})`
        : `already waiting at #${dupe.rank + 1} (${formatAge(dupe.ageMs)})`
    log(`[command-queue] not starting it twice: "${commandStr.slice(0, 80)}" is ${where}, from ${cwd}.\n`)
    return DUPLICATE_EXIT
  }

  let claimedSlot: number | null = null
  const startedAt = Date.now()
  let lastNoticeMs = -NOTICE_INTERVAL_MS
  const ac = new AbortController()
  const onStop = () => ac.abort()
  process.on('SIGINT', onStop)
  process.on('SIGTERM', onStop)

  try {
    for (let attempt = 0; !ac.signal.aborted; attempt += 1) {
      const { memAvailKb } = readMachineMetrics(env)
      const mine = Array.from({ length: slots }, (_, i) => i).filter((i) => i === 0 || memoryAdmits(minFreeMb, memAvailKb))
      const onDisk = readJsonSafe<{ pid?: number; createdAt?: number; usable?: number[] }>(ticketFile)
      if (onDisk?.pid === pid && typeof onDisk.createdAt === 'number') self.createdAt = onDisk.createdAt
      if (!(onDisk?.pid === pid && String(onDisk.usable) === String(mine) && touchTicket(ticketFile))) {
        writeLocalTicket(dir, ticketFile, { ...self, usable: mine })
      }
      const others = listLocalTickets(dir).filter((t) => t.pid !== pid && isFreshTicket(t))
      const ordered = orderTickets([...others, self])
      const rank = ordered.findIndex((t) => t.pid === pid)
      const ahead = ordered.slice(0, rank)
      const free = Array.from({ length: slots }, (_, i) => i).filter((i) => isLocalSlotFree(dir, i))
      for (const s of claimableSlots({ ahead, free, mine })) {
        if (
          tryClaimLocalSlot(dir, s, {
            pid,
            startTime,
            cwd,
            command: commandStr,
            priority: opts.priority,
            slots,
            acquiredAt: Date.now(),
            hostId: self.hostId,
            hostName: self.hostName,
          })
        ) {
          claimedSlot = s
          break
        }
      }
      if (claimedSlot !== null) break

      const waitedMs = Date.now() - startedAt
      if (waitedMs >= opts.timeoutMs) {
        log(`[command-queue] queue full: gave up waiting for ${opts.queue} after ${Math.round(waitedMs / 1000)}s.\n`)
        return TIMEOUT_EXIT
      }
      if (waitedMs - lastNoticeMs >= NOTICE_INTERVAL_MS) {
        const holders = listLocalHolders(dir)
        const who = holders.map((h) => `slot ${h.slot} (${formatAge(Date.now() - h.acquiredAt)})`).join(', ')
        log(`[command-queue] waiting for ${opts.queue}: ${slots} slot(s) busy (${who}), you are #${rank + 1}.\n`)
        lastNoticeMs = waitedMs
      }
      const delay = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** Math.min(attempt, 4))
      await sleepAsync(Math.min(delay, opts.timeoutMs - waitedMs), ac.signal)
    }
  } finally {
    process.off('SIGINT', onStop)
    process.off('SIGTERM', onStop)
    rmSync(ticketFile, { force: true })
  }

  if (claimedSlot === null) return 130

  const heldEnv: NodeJS.ProcessEnv = {
    ...env,
    [HELD_ENV]: `${opts.queue}:${claimedSlot}`,
  }

  try {
    return await runTrackedChild({
      command: opts.command,
      cwd,
      env: heldEnv,
      heartbeatMs: opts.heartbeatMs ?? HEARTBEAT_MS,
      onStart: (childPid) => updateLocalHolder(dir, claimedSlot!, { childPid }),
      onHeartbeat: async ({ output }) => {
        updateLocalHolder(dir, claimedSlot!, { output })
        return { cancel: false }
      },
    })
  } finally {
    releaseLocalSlot(dir, claimedSlot, pid)
  }
}

export async function runQueuedCommand(opts: RunOptions): Promise<number> {
  const env = opts.env ?? process.env
  const cwd = opts.cwd ?? process.cwd()
  const log = opts.log ?? ((m: string) => process.stderr.write(m))

  if (!validQueueName(opts.queue)) {
    log(`[command-queue] invalid queue name: ${opts.queue}\n`)
    return 2
  }
  if (opts.command.length === 0) {
    log('[command-queue] no command provided after --\n')
    return 2
  }
  if (env.CI) return runDirect(opts.command, cwd, env)
  if (env[HELD_ENV]) {
    log(`[command-queue] already holding ${env[HELD_ENV]}, running directly to avoid deadlock.\n`)
    return runDirect(opts.command, cwd, env)
  }

  const paths = resolvePaths(env)
  const config = opts.config ?? readConfig(paths.config)

  // Try the Orca coordinator broker first (handles both `shared` and `per-host` across local + SSH)
  const brokerCode = await runViaBroker(opts, config, cwd, env, log)
  if (brokerCode !== null) return brokerCode

  // Offline / standalone fallback to cross-platform local file queue
  return runViaLocalQueue(opts, config, cwd, env, log)
}
