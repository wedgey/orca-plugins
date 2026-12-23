/**
 * Cross-platform file-backed queue engine.
 *
 * State layout under `<stateDir>/v1/<queue>/`:
 *   slot-<i>.lock/owner.json          atomic mkdir slot lock (works on Linux, macOS, Windows)
 *   holders/slot-<i>.json             holder metadata
 *   tickets/<prio>-<ms>-<pid>.json    waiter tickets with atomic `createdAt` reordering
 *
 * Also reads Linux `flock(1)` slot-<i> files created by other `flock`-based queue clients so both tools
 * see each other's runs and avoid oversubscribing the machine.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { readJsonSafe, resolveHostPool, resolveMinFreeMb, resolveSlots, writeJsonAtomic } from './config.ts'
import { isStalled } from './output.ts'
import { PROTOCOL_VERSION, queueDir, validQueueName } from './paths.ts'
import {
  isProcessRecordLive,
  lockHoldersLinux,
  memoryAdmits,
  pidAlive,
  processStartTime,
  readMachineMetrics,
  sampleProcesses,
  stopProcessTree,
} from './system.ts'
import type {
  MoveDirection,
  OutputProgress,
  Priority,
  QueueConfig,
  QueueGroupSnapshot,
  QueueHolder,
  QueueWaiter,
} from './types.ts'

export const MIN_BACKOFF_MS = 200
export const MAX_BACKOFF_MS = 1500
export const STALE_TICKET_MS = 10_000
export const DUPLICATE_EXIT = 75
export const TIMEOUT_EXIT = 76

const TICKET_NAME = /^([a-z]+)-(\d+)-(\d+)\.json$/
const MOVES: readonly MoveDirection[] = ['top', 'up', 'down']

export type LocalTicketRecord = {
  ticket: string
  priority: Priority
  createdAt: number
  enqueuedAt: number
  mtimeMs: number
  pid: number
  startTime: number | null
  cwd: string
  command: string
  slots: number
  usable?: number[]
  hostId?: string
  hostName?: string
}

export type LocalHolderRecord = {
  slot: number
  pid: number
  childPid?: number | null
  startTime: number | null
  cwd: string
  command: string
  priority: Priority
  slots: number
  acquiredAt: number
  output?: OutputProgress | null
  hostId?: string
  hostName?: string
  orphan?: boolean
}

const priorityRank = (p: Priority) => (p === 'gate' ? 0 : 1)

export function orderTickets<T extends { priority: Priority; createdAt: number; pid: number }>(tickets: T[]): T[] {
  return [...tickets].sort(
    (a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.createdAt - b.createdAt || a.pid - b.pid,
  )
}

export function normalizeCommandForDupe(command: string | null | undefined): string {
  return String(command ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:ba)?sh -c /, '')
    .replace(/^['"]|['"]$/g, '')
}

export function sameCommand(a: string | null | undefined, b: string | null | undefined): boolean {
  return normalizeCommandForDupe(a) === normalizeCommandForDupe(b)
}

export function isFreshTicket(ticket: { mtimeMs: number }, now = Date.now(), staleAfterMs = STALE_TICKET_MS): boolean {
  return now - ticket.mtimeMs <= staleAfterMs
}

export function claimableSlots(opts: {
  ahead: { slots?: number; usable?: number[] }[]
  free: number[]
  mine: number[]
}): number[] {
  if (opts.ahead.length === 0) return opts.mine
  const left = [...opts.free]
  for (const t of opts.ahead) {
    const usable = t.usable ?? Array.from({ length: t.slots ?? 1 }, (_, i) => i)
    const idx = left.findIndex((s) => usable.includes(s))
    if (idx >= 0) left.splice(idx, 1)
  }
  return opts.mine.filter((s) => left.includes(s))
}

let cachedFlock: boolean | undefined
export function hasFlock(): boolean {
  if (cachedFlock !== undefined) return cachedFlock
  if (process.platform === 'win32') {
    cachedFlock = false
    return false
  }
  const probe = spawnSync('flock', ['--version'], { stdio: 'ignore' })
  cachedFlock = !probe.error && probe.status === 0
  return cachedFlock
}

function flockBusy(lockFile: string): boolean {
  if (!hasFlock() || !existsSync(lockFile)) return false
  return spawnSync('flock', ['-n', lockFile, 'true'], { stdio: 'ignore' }).status === 1
}

function slotLockDir(dir: string, slot: number): string {
  return join(dir, `slot-${slot}.lock`)
}

function holderFile(dir: string, slot: number): string {
  return join(dir, 'holders', `slot-${slot}.json`)
}

function ownerFile(lockDir: string): string {
  return join(lockDir, 'owner.json')
}

function isLockDirLive(lockDir: string): boolean {
  if (!existsSync(lockDir)) return false
  const owner = readJsonSafe<LocalHolderRecord>(ownerFile(lockDir))
  if (!owner) {
    // Give a freshly created lock directory 2 seconds to write owner.json before treating it as dead.
    try {
      return Date.now() - statSync(lockDir).mtimeMs < 2000
    } catch {
      return false
    }
  }
  return isProcessRecordLive(owner) || (owner.childPid ? pidAlive(owner.childPid) : false)
}

/** Reclaims a dead lock directory safely so crashed processes never leak slots. */
function reclaimDeadLockDir(lockDir: string): boolean {
  if (!existsSync(lockDir)) return true
  if (isLockDirLive(lockDir)) return false
  try {
    rmSync(lockDir, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}

export function isLocalSlotFree(dir: string, slot: number): boolean {
  const flockFile = join(dir, `slot-${slot}`)
  if (flockBusy(flockFile)) return false
  const lockDir = slotLockDir(dir, slot)
  if (!existsSync(lockDir)) return true
  return !isLockDirLive(lockDir)
}

/** Attempts to atomically acquire `slot` in `dir` via `mkdirSync`. Returns true if acquired. */
export function tryClaimLocalSlot(dir: string, slot: number, record: Omit<LocalHolderRecord, 'slot'>): boolean {
  mkdirSync(join(dir, 'holders'), { recursive: true })
  const flockFile = join(dir, `slot-${slot}`)
  if (flockBusy(flockFile)) return false
  const lockDir = slotLockDir(dir, slot)
  reclaimDeadLockDir(lockDir)
  try {
    mkdirSync(lockDir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') return false
    throw err
  }
  const full: LocalHolderRecord = { ...record, slot }
  try {
    writeFileSync(ownerFile(lockDir), JSON.stringify(full))
    writeJsonAtomic(holderFile(dir, slot), full)
    return true
  } catch {
    rmSync(lockDir, { recursive: true, force: true })
    return false
  }
}

export function updateLocalHolder(dir: string, slot: number, patch: Partial<LocalHolderRecord>): void {
  const lockDir = slotLockDir(dir, slot)
  const existing = readJsonSafe<LocalHolderRecord>(ownerFile(lockDir)) ?? readJsonSafe<LocalHolderRecord>(holderFile(dir, slot))
  if (!existing) return
  const updated: LocalHolderRecord = { ...existing, ...patch, slot }
  if (existsSync(lockDir)) writeJsonAtomic(ownerFile(lockDir), updated)
  writeJsonAtomic(holderFile(dir, slot), updated)
}

export function releaseLocalSlot(dir: string, slot: number, expectedPid?: number): void {
  const lockDir = slotLockDir(dir, slot)
  if (expectedPid !== undefined) {
    const owner = readJsonSafe<LocalHolderRecord>(ownerFile(lockDir))
    if (owner && owner.pid !== expectedPid) return
  }
  rmSync(holderFile(dir, slot), { force: true })
  rmSync(lockDir, { recursive: true, force: true })
}

export function listLocalTickets(dir: string): LocalTicketRecord[] {
  const tdir = join(dir, 'tickets')
  let names: string[]
  try {
    names = readdirSync(tdir)
  } catch {
    return []
  }
  const live: LocalTicketRecord[] = []
  for (const name of names) {
    const m = TICKET_NAME.exec(name)
    if (!m?.[1] || !m[2] || !m[3]) continue
    const file = join(tdir, name)
    const parsed = readJsonSafe<Partial<LocalTicketRecord>>(file)
    const fallbackPid = Number(m[3])
    const isAlive = parsed ? isProcessRecordLive(parsed) : pidAlive(fallbackPid)
    if (!isAlive) {
      rmSync(file, { force: true })
      continue
    }
    try {
      const mtimeMs = statSync(file).mtimeMs
      const priority: Priority = (parsed?.priority ?? m[1]) === 'gate' ? 'gate' : 'normal'
      const enqueuedAt = Number(m[2])
      live.push({
        ticket: name.slice(0, -'.json'.length),
        priority,
        createdAt: typeof parsed?.createdAt === 'number' ? parsed.createdAt : enqueuedAt,
        enqueuedAt,
        mtimeMs,
        pid: parsed?.pid ?? fallbackPid,
        startTime: parsed?.startTime ?? null,
        cwd: parsed?.cwd ?? '?',
        command: parsed?.command ?? '?',
        slots: parsed?.slots ?? 1,
        usable: parsed?.usable,
        hostId: parsed?.hostId,
        hostName: parsed?.hostName,
      })
    } catch {
      /* disappeared mid-scan */
    }
  }
  return orderTickets(live)
}

export function listLocalHolders(dir: string): LocalHolderRecord[] {
  const bySlot = new Map<number, LocalHolderRecord>()
  const hdir = join(dir, 'holders')
  try {
    for (const name of readdirSync(hdir)) {
      const m = /^slot-(\d+)\.json$/.exec(name)
      if (!m?.[1]) continue
      const slot = Number(m[1])
      const rec = readJsonSafe<LocalHolderRecord>(join(hdir, name))
      if (rec && (isProcessRecordLive(rec) || (rec.childPid ? pidAlive(rec.childPid) : false))) {
        bySlot.set(slot, { ...rec, slot })
      } else {
        // Stale holder metadata whose process died
        const flockFile = join(dir, `slot-${slot}`)
        if (!flockBusy(flockFile)) rmSync(join(hdir, name), { force: true })
      }
    }
  } catch {
    /* no holders dir */
  }
  // Check mkdir lock directories and Linux flock files for orphaned locks
  try {
    for (const name of readdirSync(dir)) {
      const lockMatch = /^slot-(\d+)\.lock$/.exec(name)
      if (lockMatch?.[1]) {
        const slot = Number(lockMatch[1])
        const lockDir = join(dir, name)
        if (!bySlot.has(slot)) {
          const owner = readJsonSafe<LocalHolderRecord>(ownerFile(lockDir))
          if (owner && (isProcessRecordLive(owner) || (owner.childPid ? pidAlive(owner.childPid) : false))) {
            bySlot.set(slot, { ...owner, slot })
          } else {
            reclaimDeadLockDir(lockDir)
          }
        }
        continue
      }
      const flockMatch = /^slot-(\d+)$/.exec(name)
      if (flockMatch?.[1]) {
        const slot = Number(flockMatch[1])
        if (!bySlot.has(slot)) {
          const file = join(dir, name)
          if (flockBusy(file)) {
            const pids = lockHoldersLinux(file)
            bySlot.set(slot, {
              slot,
              pid: pids[0] ?? 0,
              startTime: pids[0] ? processStartTime(pids[0]) : null,
              cwd: '?',
              command: '(orphaned flock run)',
              priority: 'normal',
              slots: 1,
              acquiredAt: Date.now(),
              orphan: true,
            })
          }
        }
      }
    }
  } catch {
    /* no queue dir */
  }
  return [...bySlot.values()].sort((a, b) => a.slot - b.slot)
}

export function findLocalDuplicate(
  dir: string,
  target: { command: string; cwd: string },
  opts?: { self?: { pid: number; enqueuedAt: number }; now?: number },
): { where: 'running'; slot: number; ageMs: number } | { where: 'waiting'; rank: number; ageMs: number } | null {
  const now = opts?.now ?? Date.now()
  const holder = listLocalHolders(dir).find((h) => h.cwd === target.cwd && sameCommand(h.command, target.command))
  if (holder) return { where: 'running', slot: holder.slot, ageMs: Math.max(0, now - holder.acquiredAt) }
  const waiters = listLocalTickets(dir).filter((t) => isFreshTicket(t, now))
  const before = (t: LocalTicketRecord) =>
    !opts?.self || t.enqueuedAt < opts.self.enqueuedAt || (t.enqueuedAt === opts.self.enqueuedAt && t.pid < opts.self.pid)
  const rank = waiters.findIndex(
    (t) => t.pid !== opts?.self?.pid && t.cwd === target.cwd && sameCommand(t.command, target.command) && before(t),
  )
  return rank < 0 ? null : { where: 'waiting', rank, ageMs: Math.max(0, now - waiters[rank]!.enqueuedAt) }
}

export function writeLocalTicket(
  dir: string,
  ticketFile: string,
  record: {
    pid: number
    startTime: number | null
    cwd: string
    command: string
    priority: Priority
    slots: number
    createdAt: number
    usable?: number[]
    hostId?: string
    hostName?: string
  },
): boolean {
  mkdirSync(join(dir, 'tickets'), { recursive: true })
  return writeJsonAtomic(ticketFile, record)
}

export function touchTicket(ticketFile: string): boolean {
  try {
    const now = new Date()
    utimesSync(ticketFile, now, now)
    return true
  } catch {
    return false
  }
}

export function localQueueNames(stateDir: string): string[] {
  const root = join(stateDir, `v${PROTOCOL_VERSION}`)
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && validQueueName(d.name))
      .map((d) => d.name)
      .sort()
  } catch {
    return []
  }
}

export function snapshotLocalQueues(opts: {
  stateDir: string
  config: QueueConfig
  env?: NodeJS.ProcessEnv
  hostId?: string
  hostName?: string
  sampleCpu?: boolean
  now?: number
}): QueueGroupSnapshot[] {
  const env = opts.env ?? process.env
  const hostId = opts.hostId ?? 'local'
  const hostName = opts.hostName ?? os.hostname()
  const now = opts.now ?? Date.now()
  const names = localQueueNames(opts.stateDir)
  const raw = names.map((name) => {
    const dir = queueDir(opts.stateDir, name)
    const holders = listLocalHolders(dir)
    const waiters = listLocalTickets(dir).filter((t) => isFreshTicket(t, now))
    return { name, holders, waiters }
  })
  const allPids = opts.sampleCpu ? raw.flatMap((q) => q.holders.map((h) => h.childPid || h.pid)).filter((p) => p > 0) : []
  const samples = opts.sampleCpu ? sampleProcesses(allPids) : new Map()

  return raw.map(({ name, holders, waiters }) => {
    const resolved = resolveSlots({ queue: name, hostId, config: opts.config, env })
    const pool = resolveHostPool(opts.config, hostId, hostName)
    return {
      bucket: `${pool.poolId}:${name}`,
      queue: name,
      poolKind: pool.poolKind,
      poolId: pool.poolId,
      poolName: pool.poolName,
      hostId: pool.poolKind === 'host' ? hostId : null,
      hostName: pool.poolKind === 'host' ? hostName : null,
      slots: resolved.slots,
      slotsSource: resolved.source,
      holders: holders.map<QueueHolder>((h) => {
        const samplePid = h.childPid || h.pid
        const s = samplePid > 0 ? samples.get(samplePid) : undefined
        const out = h.output ?? null
        return {
          id: `local:${name}:${h.slot}`,
          hostId: h.hostId ?? hostId,
          hostName: h.hostName ?? hostName,
          queue: name,
          slot: h.slot,
          pid: h.pid > 0 ? h.pid : null,
          cwd: h.cwd ?? null,
          workspaceName: null,
          branch: null,
          command: h.command ?? null,
          priority: h.priority ?? 'normal',
          acquiredAt: h.acquiredAt ?? null,
          ageMs: h.acquiredAt ? Math.max(0, now - h.acquiredAt) : null,
          state: h.orphan ? 'orphan' : (s?.state ?? 'unknown'),
          cpuPct: s?.cpuPct ?? null,
          memKb: s?.memKb ?? null,
          output: out,
          stalled: isStalled(out, h.acquiredAt ?? null, opts.config.stallMinutes, now),
          source: 'local-file',
        }
      }),
      waiters: waiters.map<QueueWaiter>((w, rank) => ({
        ticket: w.ticket,
        hostId: w.hostId ?? hostId,
        hostName: w.hostName ?? hostName,
        queue: name,
        pid: w.pid,
        cwd: w.cwd ?? null,
        workspaceName: null,
        branch: null,
        command: w.command ?? null,
        priority: w.priority,
        rank,
        enqueuedAt: w.enqueuedAt,
        waitedMs: Math.max(0, now - w.enqueuedAt),
        source: 'local-file',
      })),
    }
  })
}

export function isLocalQueueFull(opts: {
  stateDir: string
  queue: string
  config: QueueConfig
  env?: NodeJS.ProcessEnv
  now?: number
}): { full: boolean; holders: LocalHolderRecord[]; slots: number } {
  const env = opts.env ?? process.env
  const dir = queueDir(opts.stateDir, opts.queue)
  const { slots } = resolveSlots({ queue: opts.queue, config: opts.config, env })
  const holders = listLocalHolders(dir)
  const waiters = listLocalTickets(dir).filter((t) => isFreshTicket(t, opts.now ?? Date.now()))
  const held = new Set(holders.map((h) => h.slot))
  const free = Array.from({ length: slots }, (_, i) => i).filter((i) => !held.has(i))
  const { memAvailKb } = readMachineMetrics(env)
  const minFreeMb = resolveMinFreeMb(opts.config, env)
  const admits = (slot: number) => slot === 0 || memoryAdmits(minFreeMb, memAvailKb)
  return { full: waiters.length > 0 || !free.some(admits), holders, slots }
}

/** Stops a local slot's process tree, verifying PID and command if provided so a handoff race cannot kill the wrong run. */
export function stopLocalSlot(
  stateDir: string,
  queue: string,
  slot: number,
  opts?: { expectedPid?: number | null; expectedCommand?: string | null; graceMs?: number },
): { ok: boolean; reason?: string; stopped?: number; killed?: number } {
  if (!validQueueName(queue) || !Number.isInteger(slot) || slot < 0) {
    return { ok: false, reason: `invalid queue or slot: ${queue} ${slot}` }
  }
  const dir = queueDir(stateDir, queue)
  const holder = listLocalHolders(dir).find((h) => h.slot === slot)
  if (!holder) return { ok: false, reason: `no live holder in slot ${slot} of ${queue}` }
  if (opts?.expectedPid !== undefined && opts.expectedPid !== null && holder.pid !== opts.expectedPid) {
    return { ok: false, reason: `${queue} slot ${slot} changed hands; not stopped` }
  }
  if (opts?.expectedCommand !== undefined && opts.expectedCommand !== null && holder.command !== opts.expectedCommand) {
    return { ok: false, reason: `${queue} slot ${slot} changed hands; not stopped` }
  }
  const pid = holder.pid > 0 ? holder.pid : holder.childPid ?? 0
  if (!pid) return { ok: false, reason: `holder in slot ${slot} of ${queue} has no known PID` }
  const result = stopProcessTree(pid, opts?.graceMs ?? 5000)
  releaseLocalSlot(dir, slot)
  return { ok: result.ok, stopped: result.stopped, killed: result.killed }
}

/** The stop blocks the broker, and a CLI on another host leaves the shared queue when a poll takes over 1500 ms. */
const CANCEL_GRACE_MS = 1000

/** Ends a waiting run. Its process would write the ticket again, so the process itself has to stop. */
export function cancelLocalTicket(stateDir: string, ticket: string): { ok: boolean; reason?: string } {
  for (const queue of localQueueNames(stateDir)) {
    const mine = listLocalTickets(queueDir(stateDir, queue)).find((t) => t.ticket === ticket && isFreshTicket(t))
    if (mine) return { ok: stopProcessTree(mine.pid, CANCEL_GRACE_MS).ok }
  }
  return { ok: false, reason: 'this task no longer waits' }
}

/** Reorders a waiting ticket within its priority tier (`gate` vs `normal`) by rewriting `createdAt` atomically. */
export function moveLocalTicket(
  stateDir: string,
  ticket: string,
  where: MoveDirection,
): { ok: boolean; reason?: string; note?: string } {
  if (!MOVES.includes(where)) return { ok: false, reason: `where must be ${MOVES.join(', ')}` }
  if (!TICKET_NAME.test(`${ticket}.json`)) return { ok: false, reason: `invalid ticket id ${ticket}` }
  const queueName = localQueueNames(stateDir).find((q) =>
    existsSync(join(queueDir(stateDir, q), 'tickets', `${ticket}.json`)),
  )
  if (!queueName) return { ok: false, reason: `no waiting ticket ${ticket}` }
  const dir = queueDir(stateDir, queueName)
  const all = listLocalTickets(dir).filter((t) => isFreshTicket(t))
  const mine = all.find((t) => t.ticket === ticket)
  if (!mine) return { ok: false, reason: `no waiting ticket ${ticket}` }
  const line = all.filter((t) => t.priority === mine.priority)
  const at = line.indexOf(mine)
  const toward = where === 'down' ? 1 : -1
  if (at === (toward < 0 ? 0 : line.length - 1)) {
    const other = all[all.indexOf(mine) + toward]
    if (other && toward < 0) return { ok: false, reason: `a ${mine.priority} run cannot pass a ${other.priority} run` }
    if (other) return { ok: false, reason: `a ${mine.priority} run cannot drop behind a ${other.priority} run` }
    return { ok: true, note: toward < 0 ? 'already at the top' : 'already at the bottom' }
  }
  const keys = line.map((t) => t.createdAt)
  const order = line.filter((t) => t !== mine)
  order.splice(where === 'top' ? 0 : where === 'up' ? at - 1 : at + 1, 0, mine)
  let last = -Infinity
  order.forEach((t, i) => {
    const key = (keys[i] ?? 0) > last ? keys[i]! : last + 0.001
    last = key
    if (key === t.createdAt) return
    const file = join(dir, 'tickets', `${t.ticket}.json`)
    const onDisk = readJsonSafe<Record<string, unknown>>(file)
    if (onDisk && existsSync(file)) writeJsonAtomic(file, { ...onDisk, createdAt: key })
  })
  return { ok: true }
}
