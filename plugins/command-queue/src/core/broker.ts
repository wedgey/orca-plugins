/**
 * Multi-host coordinator HTTP broker (zero dependencies, built-in `node:http`).
 *
 * Runs inside the Orca plugin worker on `127.0.0.1:<port>` (or a configured bind address).
 * Both local CLIs and SSH remote CLIs (over `ssh -R` reverse tunnels) talk to this broker
 * using a bearer token stored in `broker.json`.
 *
 * Supports live switching between:
 *   - `per-host`: each host (`local`, `ssh:<id>`, ...) gets its own independent queue buckets
 *   - `shared`: all hosts share one global bucket per queue name (`tests`, `e2e`, ...)
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import os from 'node:os'
import { createBrokerClient } from './broker-client.ts'
import { extractMatchingCommand, findUnqueuedHeavy, hasQueued, queuedForm, triage } from './classify.ts'
import {
  configToQueueRules,
  findHostGroup,
  loadEffectiveQueueRules,
  readJsonSafe,
  resolveHostPool,
  resolveMinFreeMb,
  resolveSlots,
  writeJsonAtomic,
} from './config.ts'
import { sameCommand, snapshotLocalQueues } from './local-queue.ts'
import { isStalled } from './output.ts'
import { validQueueName } from './paths.ts'
import { memoryAdmits, readMachineMetrics } from './system.ts'
import type {
  BrokerConnectionInfo,
  FullStatusSnapshot,
  HostScope,
  HostSnapshot,
  MachineMetrics,
  MoveDirection,
  OutputProgress,
  Priority,
  QueueConfig,
  QueueGroupSnapshot,
  QueueHolder,
  QueueWaiter,
} from './types.ts'

export type BrokerOptions = {
  getConfig: () => QueueConfig
  setConfig?: (next: QueueConfig) => void
  stateDir: string
  brokerFile?: string
  launcherPath?: () => string
  resolveWorkspace?: (
    hostId: string,
    cwd: string | null,
    opts?: { workspaceId?: string | null; command?: string | null },
  ) => { workspaceId?: string | null; workspaceName: string | null; branch: string | null }
  getExternalHosts?: () => HostSnapshot[]
  onChange?: () => void
  /** Lease TTL for holders without a heartbeat (default 15_000 ms). */
  holderTtlMs?: number
  /** Lease TTL for waiters without a poll (default 10_000 ms). */
  waiterTtlMs?: number
  /** Override token for deterministic testing. */
  token?: string
  /** Preferred stable port when `config.brokerPort === 0` (falls back to ephemeral 0 on EADDRINUSE). */
  preferredPort?: number
}

type BrokerWaiter = {
  ticket: string
  hostId: string
  hostName: string
  platform: string
  queue: string
  priority: Priority
  /** Set once, when the task joins, so a later change of priority moves nothing. */
  prioritized: boolean
  enqueuedAt: number
  pid: number | null
  cwd: string
  workspaceId?: string | null
  command: string
  slotsFlag?: number
  lastSeenAt: number
  memAvailKb: number | null
  cancelled: boolean
}

type BrokerHolder = {
  id: string
  /** The ticket that became this lease. A poll repeats it when the first answer got lost. */
  ticket: string
  hostId: string
  hostName: string
  platform: string
  queue: string
  slot: number
  priority: Priority
  pid: number | null
  cwd: string
  workspaceId?: string | null
  command: string
  acquiredAt: number
  lastHeartbeatAt: number
  cpuPct: number | null
  memKb: number | null
  state: 'busy' | 'idle' | 'unknown'
  output: OutputProgress | null
  cancelRequested: boolean
}

type HostRecord = {
  hostId: string
  hostName: string
  platform: string
  lastSeenAt: number
  machine: MachineMetrics | null
}

const MAX_BODY_BYTES = 256 * 1024

export type QueueBroker = {
  readonly port: number
  readonly url: string
  readonly token: string
  start(): Promise<BrokerConnectionInfo>
  stop(): Promise<void>
  status(opts?: { sampleLocalCpu?: boolean }): FullStatusSnapshot
  stopHolder(req: {
    hostId?: string
    queue: string
    slot: number
    expectedPid?: number | null
    expectedCommand?: string | null
  }): { ok: boolean; reason?: string; note?: string }
  moveWaiter(ticket: string, where: MoveDirection): { ok: boolean; reason?: string; note?: string }
  cancelWaiter(ticket: string): { ok: boolean; reason?: string }
  /** Epoch ms of the last call from this host's own CLI since the start, or 0. */
  contactAt(hostId: string): number
  decide(input: {
    command: string
    background?: boolean
    cwd?: string
    hostId?: string
    launcher?: string
    powershell?: boolean
    env?: Record<string, string | undefined>
  }): { pass?: true; deny?: string; command?: string; suggest?: string; autoRewrite?: boolean }
  setHostScope(scope: HostScope): void
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {})
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, code: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function tokenMatches(actual: string, expected: string): boolean {
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Join order: prioritized workspaces first, and gate runs first inside each of the two groups. */
const joinTier = (w: BrokerWaiter) => (w.prioritized ? 0 : 2) + (w.priority === 'gate' ? 0 : 1)

const DEFAULT_BROKER_PORT = 47830

function resolvePersistedToken(brokerFile?: string): string | null {
  if (!brokerFile) return null
  const existing = readJsonSafe<BrokerConnectionInfo>(brokerFile)
  if (typeof existing?.token === 'string' && existing.token.trim().length >= 32) {
    return existing.token.trim()
  }
  return null
}

export function createQueueBroker(options: BrokerOptions): QueueBroker {
  const token = options.token ?? resolvePersistedToken(options.brokerFile) ?? randomBytes(32).toString('hex')
  const holderTtlMs = options.holderTtlMs ?? 15_000
  const waiterTtlMs = options.waiterTtlMs ?? 10_000

  /** The array order is the line: a task gets its place when it joins, and then only a move changes it. */
  let waiters: BrokerWaiter[] = []
  const holders = new Map<string, BrokerHolder>()
  const hosts = new Map<string, HostRecord>()

  let server: Server | null = null
  let boundPort = 0
  let boundUrl = ''
  let seq = 0
  let reaper: NodeJS.Timeout | null = null

  // A plugin update restarts the broker, so the line is on disk too. Without it, a running task would no longer hold
  // its slot, and a waiting one would end without its command.
  const lineFile = join(options.stateDir, 'broker-line.json')
  const lineSig = () => JSON.stringify([[...holders.values()].map((h) => [h.id, h.cancelRequested]), waiters.map((w) => [w.ticket, w.cancelled])])
  let savedSig = lineSig()
  const saveLine = () => {
    const sig = lineSig()
    if (sig === savedSig) return
    savedSig = sig
    writeJsonAtomic(lineFile, { holders: [...holders.values()], waiters }, 0o600)
  }
  /** Takes the saved tasks back. The ones that ended meanwhile send nothing, so the TTL drops them. */
  const restoreLine = () => {
    if (holders.size > 0 || waiters.length > 0) return
    const saved = readJsonSafe<{ holders?: BrokerHolder[]; waiters?: BrokerWaiter[] }>(lineFile)
    const now = Date.now()
    for (const h of saved?.holders ?? []) {
      if (h?.id && h.hostId && validQueueName(h.queue)) holders.set(h.id, { ...h, lastHeartbeatAt: now })
    }
    waiters = (saved?.waiters ?? []).filter((w) => w?.ticket && w.hostId && validQueueName(w.queue)).map((w) => ({ ...w, lastSeenAt: now }))
    savedSig = lineSig()
  }

  const notify = () => {
    saveLine()
    options.onChange?.()
  }

  /** The last call from each host's own CLI, agent hooks included. */
  const contacts = new Map<string, number>()

  const recordHost = (hostId: string, hostName: string, platform: string, machine?: MachineMetrics | null) => {
    const now = Date.now()
    const prev = hosts.get(hostId)
    contacts.set(hostId, now)
    hosts.set(hostId, {
      hostId,
      hostName: hostName || prev?.hostName || hostId,
      platform: platform || prev?.platform || 'unknown',
      lastSeenAt: now,
      machine: machine ?? prev?.machine ?? null,
    })
  }

  const poolFor = (hostId: string, hostName?: string) => {
    const cfg = options.getConfig()
    const knownName = hostName ?? hosts.get(hostId)?.hostName ?? (hostId === 'local' ? os.hostname() : hostId)
    return resolveHostPool(cfg, hostId, knownName)
  }

  const reapExpired = (now = Date.now()): boolean => {
    let changed = false
    for (const [id, h] of holders) {
      if (now - h.lastHeartbeatAt > holderTtlMs) {
        holders.delete(id)
        changed = true
      }
    }
    const live = waiters.filter((w) => now - w.lastSeenAt <= waiterTtlMs)
    if (live.length !== waiters.length) changed = true
    waiters = live
    return changed
  }

  const slotLimit = (queue: string, hostId: string, flag?: number): { slots: number; source: 'config' | 'env' } => {
    return resolveSlots({
      flag,
      queue,
      hostId,
      config: options.getConfig(),
    })
  }

  /** Holders currently occupying `queue` within the same pool as `hostId` (`all`, `group:<id>`, or `<hostId>`). */
  const activeHoldersFor = (queue: string, hostId: string): BrokerHolder[] => {
    const targetPool = poolFor(hostId).poolId
    const list: BrokerHolder[] = []
    for (const h of holders.values()) {
      if (h.queue !== queue) continue
      if (poolFor(h.hostId, h.hostName).poolId !== targetPool) continue
      list.push(h)
    }
    return list
  }

  const findWaiter = (ticket: string) => waiters.find((w) => w.ticket === ticket)
  const dropWaiter = (ticket: string): boolean => {
    const before = waiters.length
    waiters = waiters.filter((w) => w.ticket !== ticket)
    return waiters.length < before
  }

  /** Waiters currently lined up for `queue` within the same pool as `hostId`, in line order. */
  const orderedWaitersFor = (queue: string, hostId: string): BrokerWaiter[] => {
    const targetPool = poolFor(hostId).poolId
    return waiters.filter(
      (w) => w.queue === queue && !w.cancelled && poolFor(w.hostId, w.hostName).poolId === targetPool,
    )
  }

  /** Puts a new waiter behind the last one of its own tier or a better one, and ahead of the rest of its line. */
  const joinLine = (w: BrokerWaiter) => {
    const line = orderedWaitersFor(w.queue, w.hostId)
    const last = line.filter((other) => joinTier(other) <= joinTier(w)).at(-1)
    const at = last ? waiters.indexOf(last) + 1 : line[0] ? waiters.indexOf(line[0]) : waiters.length
    waiters.splice(at, 0, w)
  }

  const findDuplicate = (
    hostId: string,
    queue: string,
    cwd: string,
    command: string,
    excludeTicket?: string,
  ): { where: 'running'; slot: number; ageMs: number } | { where: 'waiting'; rank: number; ageMs: number } | null => {
    const now = Date.now()
    for (const h of activeHoldersFor(queue, hostId)) {
      if (h.hostId === hostId && h.cwd === cwd && sameCommand(h.command, command)) {
        return { where: 'running', slot: h.slot, ageMs: Math.max(0, now - h.acquiredAt) }
      }
    }
    const line = orderedWaitersFor(queue, hostId)
    const idx = line.findIndex(
      (w) => w.ticket !== excludeTicket && w.hostId === hostId && w.cwd === cwd && sameCommand(w.command, command),
    )
    return idx >= 0 ? { where: 'waiting', rank: idx, ageMs: Math.max(0, now - line[idx]!.enqueuedAt) } : null
  }

  /** Evaluates whether waiter `w` may claim a free slot right now. */
  const tryPromoteWaiter = (w: BrokerWaiter, now = Date.now()): BrokerHolder | null => {
    const cfg = options.getConfig()
    const { slots } = slotLimit(w.queue, w.hostId, w.slotsFlag)
    const active = activeHoldersFor(w.queue, w.hostId)
    const usedSlots = new Set(active.map((h) => h.slot))
    const freeSlots = Array.from({ length: slots }, (_, i) => i).filter((s) => !usedSlots.has(s))
    if (freeSlots.length === 0) return null

    const minFreeMb = resolveMinFreeMb(cfg)
    const usableOf = (item: BrokerWaiter) =>
      Array.from({ length: slotLimit(item.queue, item.hostId, item.slotsFlag).slots }, (_, i) => i).filter(
        (s) => s === 0 || memoryAdmits(minFreeMb, item.memAvailKb),
      )

    const line = orderedWaitersFor(w.queue, w.hostId)
    const rank = line.findIndex((x) => x.ticket === w.ticket)
    if (rank < 0) return null

    // Reserve free slots for earlier waiters that can actually use them (matching queue.mjs claimableSlots).
    const remaining = [...freeSlots]
    for (const earlier of line.slice(0, rank)) {
      const usable = usableOf(earlier)
      const k = remaining.findIndex((s) => usable.includes(s))
      if (k >= 0) remaining.splice(k, 1)
    }

    const myUsable = usableOf(w)
    const chosen = myUsable.find((s) => remaining.includes(s))
    if (chosen === undefined) return null

    dropWaiter(w.ticket)
    const holder: BrokerHolder = {
      id: `lease-${now}-${++seq}`,
      ticket: w.ticket,
      hostId: w.hostId,
      hostName: w.hostName,
      platform: w.platform,
      queue: w.queue,
      slot: chosen,
      priority: w.priority,
      pid: w.pid,
      cwd: w.cwd,
      workspaceId: w.workspaceId ?? null,
      command: w.command,
      acquiredAt: now,
      lastHeartbeatAt: now,
      cpuPct: null,
      memKb: null,
      state: 'busy',
      output: null,
      cancelRequested: false,
    }
    holders.set(holder.id, holder)
    notify()
    return holder
  }

  const buildStatus = (opts?: { sampleLocalCpu?: boolean }): FullStatusSnapshot => {
    const now = Date.now()
    reapExpired(now)
    const cfg = options.getConfig()
    const scope = cfg.hostScope
    const localMachine = readMachineMetrics()
    const localHostName = os.hostname()

    // Merge broker-managed queues with any standalone local-file runs (e.g., runs from another file-queue client or offline runs)
    const localFileGroups = snapshotLocalQueues({
      stateDir: options.stateDir,
      config: cfg,
      hostId: 'local',
      hostName: localHostName,
      sampleCpu: opts?.sampleLocalCpu ?? false,
      now,
    })

    const groupMap = new Map<string, QueueGroupSnapshot>()
    const ensureGroup = (queue: string, hostId: string, hostName: string): QueueGroupSnapshot => {
      const pool = poolFor(hostId, hostName)
      const key = `${pool.poolId}:${queue}`
      let g = groupMap.get(key)
      if (!g) {
        const resolved = slotLimit(queue, hostId)
        g = {
          bucket: key,
          queue,
          poolKind: pool.poolKind,
          poolId: pool.poolId,
          poolName: pool.poolName,
          hostId: pool.poolKind === 'host' ? hostId : null,
          hostName: pool.poolKind === 'host' ? hostName : null,
          slots: resolved.slots,
          slotsSource: resolved.source,
          holders: [],
          waiters: [],
        }
        groupMap.set(key, g)
      }
      return g
    }

    const configRules = configToQueueRules(cfg)
    for (const h of holders.values()) {
      const g = ensureGroup(h.queue, h.hostId, h.hostName)
      const ws = options.resolveWorkspace?.(h.hostId, h.cwd, { workspaceId: h.workspaceId, command: h.command }) ?? {
        workspaceName: null,
        branch: null,
      }
      g.holders.push({
        id: h.id,
        hostId: h.hostId,
        hostName: h.hostName,
        queue: h.queue,
        slot: h.slot,
        pid: h.pid,
        cwd: h.cwd,
        workspaceId: ws.workspaceId ?? null,
        workspaceName: ws.workspaceName,
        branch: ws.branch,
        command: h.command,
        matchedCommand: extractMatchingCommand(h.command, configRules, h.queue),
        priority: h.priority,
        acquiredAt: h.acquiredAt,
        ageMs: Math.max(0, now - h.acquiredAt),
        state: h.state,
        cpuPct: h.cpuPct,
        memKb: h.memKb,
        output: h.output,
        stalled: isStalled(h.output, h.acquiredAt, cfg.stallMinutes, now),
        source: 'broker',
      })
    }

    for (const w of waiters) {
      if (w.cancelled) continue
      const g = ensureGroup(w.queue, w.hostId, w.hostName)
      const ws = options.resolveWorkspace?.(w.hostId, w.cwd, { workspaceId: w.workspaceId, command: w.command }) ?? {
        workspaceName: null,
        branch: null,
      }
      g.waiters.push({
        ticket: w.ticket,
        hostId: w.hostId,
        hostName: w.hostName,
        queue: w.queue,
        pid: w.pid,
        cwd: w.cwd,
        workspaceId: ws.workspaceId ?? null,
        workspaceName: ws.workspaceName,
        branch: ws.branch,
        command: w.command,
        matchedCommand: extractMatchingCommand(w.command, configRules, w.queue),
        priority: w.priority,
        prioritized: w.prioritized,
        rank: g.waiters.length,
        enqueuedAt: w.enqueuedAt,
        waitedMs: Math.max(0, now - w.enqueuedAt),
        source: 'broker',
      })
    }

    // Merge local-file runs that aren't already tracked by the broker
    for (const lg of localFileGroups) {
      if (lg.holders.length === 0 && lg.waiters.length === 0) continue
      const g = ensureGroup(lg.queue, 'local', localHostName)
      for (const h of lg.holders) {
        const dup = g.holders.some((b) => b.hostId === 'local' && b.pid !== null && b.pid === h.pid)
        if (!dup) {
          const ws = options.resolveWorkspace?.('local', h.cwd) ?? { workspaceName: null, branch: null }
          g.holders.push({
            ...h,
            workspaceId: ws.workspaceId ?? null,
            workspaceName: ws.workspaceName,
            branch: ws.branch,
            matchedCommand: extractMatchingCommand(h.command, configRules, lg.queue),
          })
        }
      }
      for (const w of lg.waiters) {
        const dup = g.waiters.some((b) => b.hostId === 'local' && b.pid !== null && b.pid === w.pid)
        if (!dup) {
          const ws = options.resolveWorkspace?.('local', w.cwd) ?? { workspaceName: null, branch: null }
          g.waiters.push({
            ...w,
            workspaceId: ws.workspaceId ?? null,
            workspaceName: ws.workspaceName,
            branch: ws.branch,
            matchedCommand: extractMatchingCommand(w.command, configRules, lg.queue),
            rank: g.waiters.length,
          })
        }
      }
    }

    const queues = [...groupMap.values()].sort((a, b) => a.bucket.localeCompare(b.bucket))
    for (const q of queues) {
      q.holders.sort((a, b) => a.slot - b.slot || (a.acquiredAt ?? 0) - (b.acquiredAt ?? 0))
    }

    // Build host list: local + external/configured SSH hosts + any ad-hoc seen hosts
    const hostMap = new Map<string, HostSnapshot>()
    const attachGroup = (snap: HostSnapshot): HostSnapshot => {
      const grp = findHostGroup(cfg, snap.hostId)
      return { ...snap, groupId: grp?.id ?? null, groupName: grp?.name ?? null }
    }
    hostMap.set(
      'local',
      attachGroup({
        hostId: 'local',
        hostName: localHostName,
        platform: process.platform,
        kind: 'local',
        connected: true,
        lastSeenAt: now,
        machine: localMachine,
      }),
    )
    for (const ext of options.getExternalHosts?.() ?? []) {
      hostMap.set(ext.hostId, attachGroup(ext))
    }
    for (const h of hosts.values()) {
      if (h.hostId === 'local') continue
      const existing = hostMap.get(h.hostId)
      if (existing) {
        // The newest reading wins, but an older CLI leaves swap out, so the other reading fills that in.
        const readAt = existing.lastSeenAt ?? 0
        const [older, newer] = readAt > h.lastSeenAt ? [h.machine, existing.machine] : [existing.machine, h.machine]
        existing.machine = older && newer ? { ...older, ...newer } : (newer ?? older)
        existing.lastSeenAt = Math.max(readAt, h.lastSeenAt)
        existing.connected = existing.connected || now - h.lastSeenAt < 60_000
      } else {
        hostMap.set(
          h.hostId,
          attachGroup({
            hostId: h.hostId,
            hostName: h.hostName,
            platform: h.platform,
            kind: 'ssh',
            connected: now - h.lastSeenAt < 60_000,
            lastSeenAt: h.lastSeenAt,
            machine: h.machine,
          }),
        )
      }
    }

    return {
      protocol: 1,
      hostScope: scope,
      updatedAt: now,
      brokerUrl: boundUrl || null,
      machine: localMachine,
      hosts: [...hostMap.values()],
      queues,
    }
  }

  const stopHolder = (req: {
    hostId?: string
    queue: string
    slot: number
    expectedPid?: number | null
    expectedCommand?: string | null
  }): { ok: boolean; reason?: string; note?: string } => {
    reapExpired()
    const matches = [...holders.values()].filter(
      (h) => h.queue === req.queue && h.slot === req.slot && (!req.hostId || h.hostId === req.hostId),
    )
    const target = matches[0]
    if (!target) return { ok: false, reason: `no live holder in slot ${req.slot} of ${req.queue}` }
    if (req.expectedPid !== undefined && req.expectedPid !== null && target.pid !== req.expectedPid) {
      return { ok: false, reason: `${req.queue} slot ${req.slot} changed hands; not stopped` }
    }
    if (req.expectedCommand !== undefined && req.expectedCommand !== null && target.command !== req.expectedCommand) {
      return { ok: false, reason: `${req.queue} slot ${req.slot} changed hands; not stopped` }
    }
    target.cancelRequested = true
    notify()
    return { ok: true, note: `stop requested for ${target.hostName} ${target.queue} slot ${target.slot}` }
  }

  const moveWaiter = (ticket: string, where: MoveDirection): { ok: boolean; reason?: string; note?: string } => {
    reapExpired()
    if (where !== 'top' && where !== 'up' && where !== 'down') {
      return { ok: false, reason: 'where must be top, up, or down' }
    }
    const mine = findWaiter(ticket)
    if (!mine || mine.cancelled) return { ok: false, reason: `no waiting ticket ${ticket}` }
    const line = orderedWaitersFor(mine.queue, mine.hostId)
    const at = line.indexOf(mine)
    const target = line[where === 'top' ? 0 : where === 'up' ? at - 1 : at + 1]
    if (!target || target === mine) {
      return { ok: true, note: where === 'down' ? 'already at the bottom' : 'already at the top' }
    }
    waiters.splice(waiters.indexOf(mine), 1)
    waiters.splice(waiters.indexOf(target) + (where === 'down' ? 1 : 0), 0, mine)
    notify()
    return { ok: true }
  }

  const cancelWaiter = (ticket: string): { ok: boolean; reason?: string } => {
    reapExpired()
    const mine = findWaiter(ticket)
    if (!mine || mine.cancelled) return { ok: false, reason: 'this task no longer waits' }
    // Its next poll reads this and ends the command, so the entry stays until then.
    mine.cancelled = true
    notify()
    return { ok: true }
  }

  const decide: QueueBroker['decide'] = (input) => {
    reapExpired()
    const env = input.env ?? {}
    const cwd = input.cwd || process.cwd()
    const hostId = input.hostId || 'local'
    const cfg = options.getConfig()
    const rules = hostId === 'local' ? loadEffectiveQueueRules(cwd, env, cfg) : configToQueueRules(cfg)
    const triaged = triage(input.command, input.background, env, rules)
    if ('deny' in triaged) return { deny: triaged.deny }
    if ('pass' in triaged) return { pass: true }

    const pool = poolFor(hostId)
    const heavy = findUnqueuedHeavy(input.command, rules)
    const targetQueue = heavy?.queue ?? (hasQueued(input.command) ? 'tests' : null)
    if (!targetQueue) return { pass: true }

    if (heavy) {
      const dupe = findDuplicate(hostId, targetQueue, cwd, input.command)
      if (dupe) {
        const where =
          dupe.where === 'running'
            ? `already running in slot ${dupe.slot} of ${targetQueue}`
            : `already waiting at #${dupe.rank + 1} in ${targetQueue}`
        return {
          deny: `[command-queue] not starting it twice: "${input.command.slice(0, 80)}" is ${where} from ${cwd}. Wait for that run instead.`,
        }
      }
    }

    // Deny foreground heavy commands when the pool's lane is full so agents don't stall a turn
    if (input.background !== true) {
      const { slots } = slotLimit(targetQueue, hostId)
      const active = activeHoldersFor(targetQueue, hostId)
      const waiting = orderedWaitersFor(targetQueue, hostId)
      const hostInfo = hosts.get(hostId)
      const memAvail = hostId === 'local' ? readMachineMetrics().memAvailKb : (hostInfo?.machine?.memAvailKb ?? null)
      const minFreeMb = resolveMinFreeMb(cfg)
      const heldSlots = new Set(active.map((h) => h.slot))
      const freeSlots = Array.from({ length: slots }, (_, i) => i).filter((s) => !heldSlots.has(s))
      const canTake = freeSlots.some((s) => s === 0 || memoryAdmits(minFreeMb, memAvail))
      if (waiting.length > 0 || !canTake) {
        const who = active.map((h) => `${h.hostName}:${h.command.slice(0, 40)}`).join(', ') || 'waiters ahead'
        return {
          deny: `[command-queue] the ${targetQueue} lane (${pool.poolName}) is full (${active.length}/${slots} held by ${who}). Run this heavy command in the background instead of blocking the foreground turn.`,
        }
      }
    }

    if (!heavy) return { pass: true }

    const launcher = input.launcher?.trim() || options.launcherPath?.() || 'command-queue'
    const wrapped = queuedForm(input.command, heavy.queue, launcher, { powershell: input.powershell })
    const suggest = `"${heavy.segment}" is routed to the "${heavy.queue}" lane (${pool.poolName}). Run it as:\n${wrapped}`
    return { command: wrapped, suggest, autoRewrite: cfg.autoRewriteClaude }
  }

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const auth = req.headers.authorization ?? ''
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : ''
    if (!tokenMatches(presented, token)) {
      sendJson(res, 401, { ok: false, error: 'unauthorized' })
      return
    }

    if (req.method === 'GET' && url.pathname === '/v1/health') {
      sendJson(res, 200, { ok: true, protocol: 1, hostScope: options.getConfig().hostScope })
      return
    }

    if (req.method === 'GET' && url.pathname === '/v1/status') {
      const sample = url.searchParams.get('sample') === '1'
      sendJson(res, 200, buildStatus({ sampleLocalCpu: sample }))
      return
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }

    let body: Record<string, unknown>
    try {
      body = await readJsonBody(req)
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'bad body' })
      return
    }

    const now = Date.now()
    reapExpired(now)

    if (url.pathname === '/v1/enqueue') {
      const queue = typeof body.queue === 'string' && validQueueName(body.queue) ? body.queue : 'default'
      const priority: Priority = body.priority === 'gate' ? 'gate' : 'normal'
      const hostId = typeof body.hostId === 'string' && body.hostId.trim() ? body.hostId.trim() : 'local'
      const hostName = typeof body.hostName === 'string' && body.hostName.trim() ? body.hostName.trim() : hostId
      const platform = typeof body.platform === 'string' ? body.platform : 'unknown'
      const cwd = typeof body.cwd === 'string' ? body.cwd : '?'
      const command = typeof body.command === 'string' ? body.command : '?'
      const pid = typeof body.pid === 'number' ? body.pid : null
      const slotsFlag = typeof body.slots === 'number' && body.slots > 0 ? body.slots : undefined
      const workspaceId = typeof body.workspaceId === 'string' && body.workspaceId.trim() ? body.workspaceId.trim() : null
      const machine = body.machine && typeof body.machine === 'object' ? (body.machine as MachineMetrics) : null
      recordHost(hostId, hostName, platform, machine)

      const dupe = findDuplicate(hostId, queue, cwd, command)
      if (dupe) {
        sendJson(res, 409, { ok: false, duplicate: dupe })
        return
      }

      const ticket = `${priority}-${now}-${pid ?? 0}-${++seq}`
      const joiningId = options.resolveWorkspace?.(hostId, cwd, { workspaceId, command }).workspaceId ?? workspaceId
      const waiter: BrokerWaiter = {
        ticket,
        hostId,
        hostName,
        platform,
        queue,
        priority,
        prioritized: options.getConfig().priorityWorkspaces.some((p) => p.id === joiningId),
        enqueuedAt: now,
        pid,
        cwd,
        workspaceId,
        command,
        slotsFlag,
        lastSeenAt: now,
        memAvailKb: machine?.memAvailKb ?? null,
        cancelled: false,
      }
      joinLine(waiter)
      const granted = tryPromoteWaiter(waiter, now)
      if (granted) {
        sendJson(res, 200, { ok: true, state: 'granted', leaseId: granted.id, slot: granted.slot, hostScope: options.getConfig().hostScope })
        return
      }
      notify()
      const line = orderedWaitersFor(queue, hostId)
      const rank = Math.max(0, line.findIndex((w) => w.ticket === ticket))
      const { slots } = slotLimit(queue, hostId, slotsFlag)
      sendJson(res, 200, {
        ok: true,
        state: 'waiting',
        ticket,
        rank,
        slots,
        hostScope: options.getConfig().hostScope,
        holders: activeHoldersFor(queue, hostId).map((h) => ({
          hostName: h.hostName,
          slot: h.slot,
          command: h.command,
          ageMs: now - h.acquiredAt,
        })),
      })
      return
    }

    if (url.pathname === '/v1/poll') {
      const ticket = typeof body.ticket === 'string' ? body.ticket : ''
      const w = findWaiter(ticket)
      const lease = w ? undefined : [...holders.values()].find((h) => ticket !== '' && h.ticket === ticket)
      if (lease) {
        lease.lastHeartbeatAt = now
        sendJson(res, 200, { ok: true, state: 'granted', leaseId: lease.id, slot: lease.slot, hostScope: options.getConfig().hostScope })
        return
      }
      if (!w) {
        sendJson(res, 404, { ok: false, error: 'unknown ticket' })
        return
      }
      w.lastSeenAt = now
      const machine = body.machine && typeof body.machine === 'object' ? (body.machine as MachineMetrics) : null
      if (machine) {
        w.memAvailKb = machine.memAvailKb
        recordHost(w.hostId, w.hostName, w.platform, machine)
      }
      // The entry stays until the CLI releases it, so a lost answer can repeat.
      if (w.cancelled) {
        sendJson(res, 200, { ok: true, state: 'cancelled' })
        return
      }
      const granted = tryPromoteWaiter(w, now)
      if (granted) {
        sendJson(res, 200, { ok: true, state: 'granted', leaseId: granted.id, slot: granted.slot, hostScope: options.getConfig().hostScope })
        return
      }
      const line = orderedWaitersFor(w.queue, w.hostId)
      const rank = Math.max(0, line.findIndex((x) => x.ticket === ticket))
      const { slots } = slotLimit(w.queue, w.hostId, w.slotsFlag)
      sendJson(res, 200, {
        ok: true,
        state: 'waiting',
        ticket,
        rank,
        slots,
        hostScope: options.getConfig().hostScope,
        holders: activeHoldersFor(w.queue, w.hostId).map((h) => ({
          hostName: h.hostName,
          slot: h.slot,
          command: h.command,
          ageMs: now - h.acquiredAt,
        })),
      })
      return
    }

    if (url.pathname === '/v1/heartbeat') {
      const leaseId = typeof body.leaseId === 'string' ? body.leaseId : ''
      const h = holders.get(leaseId)
      if (!h) {
        sendJson(res, 404, { ok: false, error: 'unknown lease' })
        return
      }
      h.lastHeartbeatAt = now
      if (typeof body.pid === 'number') h.pid = body.pid
      if (typeof body.cpuPct === 'number' || body.cpuPct === null) h.cpuPct = body.cpuPct
      if (typeof body.memKb === 'number' || body.memKb === null) h.memKb = body.memKb
      if (body.state === 'busy' || body.state === 'idle' || body.state === 'unknown') h.state = body.state
      if (body.output && typeof body.output === 'object') h.output = body.output as OutputProgress
      if (body.machine && typeof body.machine === 'object') {
        recordHost(h.hostId, h.hostName, h.platform, body.machine as MachineMetrics)
      }
      notify()
      sendJson(res, 200, { ok: true, cancelRequested: h.cancelRequested })
      return
    }

    if (url.pathname === '/v1/release') {
      const leaseId = typeof body.leaseId === 'string' ? body.leaseId : ''
      const ticket = typeof body.ticket === 'string' ? body.ticket : ''
      let removed = false
      if (leaseId && holders.delete(leaseId)) removed = true
      if (ticket && dropWaiter(ticket)) removed = true
      for (const h of holders.values()) if (ticket && h.ticket === ticket) removed = holders.delete(h.id)
      if (removed) notify()
      sendJson(res, 200, { ok: true, removed })
      return
    }

    if (url.pathname === '/v1/stop') {
      const queue = typeof body.queue === 'string' ? body.queue : ''
      const slot = typeof body.slot === 'number' ? body.slot : Number.parseInt(String(body.slot ?? ''), 10)
      const hostId = typeof body.hostId === 'string' ? body.hostId : undefined
      const result = stopHolder({
        hostId,
        queue,
        slot,
        expectedPid: typeof body.expectedPid === 'number' ? body.expectedPid : undefined,
        expectedCommand: typeof body.expectedCommand === 'string' ? body.expectedCommand : undefined,
      })
      sendJson(res, result.ok ? 200 : 400, result)
      return
    }

    if (url.pathname === '/v1/move') {
      const ticket = typeof body.ticket === 'string' ? body.ticket : ''
      const where = body.where as MoveDirection
      const result = moveWaiter(ticket, where)
      sendJson(res, result.ok ? 200 : 400, result)
      return
    }

    if (url.pathname === '/v1/decide') {
      if (typeof body.hostId === 'string') contacts.set(body.hostId, now)
      const result = decide({
        command: typeof body.command === 'string' ? body.command : '',
        background: body.background === true,
        cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
        hostId: typeof body.hostId === 'string' ? body.hostId : 'local',
        launcher: typeof body.launcher === 'string' && body.launcher.trim() ? body.launcher.trim() : undefined,
        powershell: body.powershell === true,
        env: body.env && typeof body.env === 'object' ? (body.env as Record<string, string | undefined>) : undefined,
      })
      sendJson(res, 200, result)
      return
    }

    if (url.pathname === '/v1/host-heartbeat') {
      const hostId = typeof body.hostId === 'string' ? body.hostId : ''
      const hostName = typeof body.hostName === 'string' ? body.hostName : hostId
      const platform = typeof body.platform === 'string' ? body.platform : 'unknown'
      const machine = body.machine && typeof body.machine === 'object' ? (body.machine as MachineMetrics) : null
      if (hostId) {
        recordHost(hostId, hostName, platform, machine)
        notify()
      }
      sendJson(res, 200, { ok: true, hostScope: options.getConfig().hostScope })
      return
    }

    sendJson(res, 404, { ok: false, error: 'not found' })
  }

  return {
    get port() {
      return boundPort
    },
    get url() {
      return boundUrl
    },
    get token() {
      return token
    },
    async start(): Promise<BrokerConnectionInfo> {
      const cfg = options.getConfig()
      server = createServer((req, res) => {
        void handleRequest(req, res).catch((err) => {
          if (!res.headersSent) sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : 'internal error' })
        })
      })
      const listenOn = (port: number) =>
        new Promise<void>((resolve, reject) => {
          const onErr = (err: NodeJS.ErrnoException) => reject(err)
          server!.once('error', onErr)
          server!.listen(port, cfg.brokerBind, () => {
            server!.off('error', onErr)
            resolve()
          })
        })
      const preferred =
        cfg.brokerPort > 0
          ? cfg.brokerPort
          : options.preferredPort !== undefined
            ? options.preferredPort
            : options.brokerFile
              ? DEFAULT_BROKER_PORT
              : 0
      // During plugin reloads the previous worker may still be releasing `preferred`; retry briefly before falling back.
      const retryDelaysMs = cfg.brokerPort === 0 && preferred !== 0 ? [150, 250, 350, 400] : []
      let bound = false
      for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
        try {
          await listenOn(preferred)
          bound = true
          break
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code
          const canRetry = code === 'EADDRINUSE' && attempt < retryDelaysMs.length
          if (canRetry) {
            await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]))
            continue
          }
          if (cfg.brokerPort === 0 && preferred !== 0 && (code === 'EADDRINUSE' || code === 'EACCES')) {
            await listenOn(0)
            bound = true
            break
          }
          throw err
        }
      }
      if (!bound) await listenOn(0)
      // Not earlier: the broker before this one can grant a slot until it frees the port.
      restoreLine()
      const addr = server.address()
      boundPort = typeof addr === 'object' && addr ? addr.port : cfg.brokerPort
      const connectHost = cfg.brokerBind === '0.0.0.0' || cfg.brokerBind === '::' ? '127.0.0.1' : cfg.brokerBind
      boundUrl = `http://${connectHost}:${boundPort}`
      const info: BrokerConnectionInfo = {
        url: boundUrl,
        token,
        hostId: 'local',
        hostName: os.hostname(),
        pid: process.pid,
        updatedAt: Date.now(),
      }
      // Another computer's queue set this host up. While it answers, this host's tasks belong there.
      const setUpBy = options.brokerFile ? readJsonSafe<BrokerConnectionInfo>(options.brokerFile) : null
      const taken =
        Boolean(setUpBy?.url && setUpBy.url !== boundUrl && setUpBy.token && setUpBy.hostId && setUpBy.hostId !== 'local') &&
        (await createBrokerClient(setUpBy!).health(3000)).ok
      if (options.brokerFile && !taken) {
        writeJsonAtomic(options.brokerFile, info, 0o600)
      }
      reaper = setInterval(() => {
        if (reapExpired()) notify()
        else saveLine()
      }, 2000)
      reaper.unref()
      return info
    },
    async stop(): Promise<void> {
      if (reaper) {
        clearInterval(reaper)
        reaper = null
      }
      if (server) {
        const s = server
        server = null
        await new Promise<void>((resolve) => s.close(() => resolve()))
      }
    },
    status: buildStatus,
    stopHolder,
    moveWaiter,
    cancelWaiter,
    contactAt: (hostId) => contacts.get(hostId) ?? 0,
    decide,
    setHostScope(scope: HostScope) {
      const current = options.getConfig()
      if (current.hostScope === scope) return
      options.setConfig?.({ ...current, hostScope: scope })
      notify()
    },
  }
}
