/** Durable, machine-wide admission. The broker is an observer, never the lock owner. */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sleepSync } from './system.ts'
import type { MoveDirection, OutputProgress, Priority, QueueConfig } from './types.ts'
export const MACHINE_HELD_ENV = 'COMMAND_QUEUE_MACHINE_LEASE'
export type MachineProcess = {
  pid: number
  start: string
}

type ObservedProcess = MachineProcess & {
  ppid: number
  pgid: number
  zombie: boolean
}

export type MachineBranch = {
  id: string
  parent: string | null
  owner: MachineProcess
  child: MachineProcess | null
  pgid: number | null
  known: MachineProcess[]
  finished: boolean
}

export type MachineLease = {
  id: string
  queue: string
  slot: number
  owner: MachineProcess
  child: MachineProcess | null
  cwd: string
  command: string
  priority: Priority
  acquiredAt: number
  branches: MachineBranch[]
  cancelRequested: boolean
  output: OutputProgress | null
}

export type MachineTicket = {
  id: string
  queue: string
  owner: MachineProcess
  cwd: string
  command: string
  priority: Priority
  createdAt: number
  order: number
  laneSlots: number
  parentLease: string | null
  parentBranch: string | null
}

type State = {
  /** Persisted tombstone: only explicit setup may reopen admission. */
  shutdown?: boolean
  version: 1
  sequence: number
  tickets: MachineTicket[]
  holders: MachineLease[]
}

export type MachineSnapshot = {
  shutdown: boolean
  holders: MachineLease[]
  tickets: MachineTicket[]
  machineSlots: number
}

type Context = {
  state: State
  processes: Map<number, ObservedProcess>
}
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const identity = (value: unknown): value is MachineProcess => record(value) && positive(value.pid) && text(value.start)
const priority = (value: unknown): value is Priority => value === 'gate' || value === 'normal'
function validState(value: unknown): value is State {
  if (!record(value)
      || (value.shutdown !== undefined && typeof value.shutdown !== 'boolean')
      || value.version !== 1
      || typeof value.sequence !== 'number'
      || !Number.isSafeInteger(value.sequence)
      || value.sequence < 0
      || !Array.isArray(value.tickets)
      || !Array.isArray(value.holders))
    return false
  const ticketIds = new Set<string>()
  const leaseIds = new Set<string>()
  for (const ticket of value.tickets) {
    if (!record(ticket)
      || !text(ticket.id)
      || ticketIds.has(ticket.id)
      || !text(ticket.queue)
      || !identity(ticket.owner)
      || typeof ticket.cwd !== 'string'
      || typeof ticket.command !== 'string'
      || !priority(ticket.priority)
      || typeof ticket.createdAt !== 'number'
      || !Number.isFinite(ticket.createdAt)
      || typeof ticket.order !== 'number'
      || !Number.isFinite(ticket.order)
      || !positive(ticket.laneSlots)
      || !(ticket.parentLease === null
      || text(ticket.parentLease))
      || !(ticket.parentBranch === null
      || text(ticket.parentBranch)))
      return false
    ticketIds.add(ticket.id)
  }
  for (const lease of value.holders) {
    if (!record(lease)
      || !text(lease.id)
      || leaseIds.has(lease.id)
      || !text(lease.queue)
      || !identity(lease.owner)
      || !(lease.child === null
      || identity(lease.child))
      || typeof lease.slot !== 'number'
      || !Number.isSafeInteger(lease.slot)
      || lease.slot < 0
      || typeof lease.cwd !== 'string'
      || typeof lease.command !== 'string'
      || !priority(lease.priority)
      || typeof lease.acquiredAt !== 'number'
      || !Number.isFinite(lease.acquiredAt)
      || typeof lease.cancelRequested !== 'boolean'
      || !Array.isArray(lease.branches)
      || lease.branches.length === 0)
      return false
    leaseIds.add(lease.id)
    const branchIds = new Set<string>()
    for (const branch of lease.branches) {
      if (!record(branch)
      || !text(branch.id)
      || branchIds.has(branch.id)
      || !(branch.parent === null
      || text(branch.parent))
      || !identity(branch.owner)
      || !(branch.child === null
      || identity(branch.child))
      || !(branch.pgid === null
      || positive(branch.pgid))
      || typeof branch.finished !== 'boolean'
      || !Array.isArray(branch.known)
      || !branch.known.every(identity))
        return false
      branchIds.add(branch.id)
    }
  }
  return true
}
/** A failed process inspection is an admission error, never proof that work exited. */
function inspect(): Map<number, ObservedProcess> {
  if (process.platform !== 'darwin')
    throw new Error('claude-macos requires macOS process inspection and lockf')
  const out = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,lstart=,stat='], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, timeout: 5000 })
  if (out.error || out.status !== 0 || !out.stdout)
    throw new Error('Cannot inspect processes; machine gate remains closed')
  const rows = new Map<number, ObservedProcess>()
  for (const line of out.stdout.split('\n')) {
    if (!line.trim())
      continue
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(\S+)/.exec(line)
    if (!m)
      throw new Error('Invalid process inspection; machine gate remains closed')
    const pid = Number(m[1])
    rows.set(pid, { pid, ppid: Number(m[2]), pgid: Number(m[3]), start: m[4]!.replace(/\s+/g, ' '), zombie: m[5]!.startsWith('Z') })
  }
  if (!rows.has(process.pid))
    throw new Error('Incomplete process inspection; machine gate remains closed')
  return rows
}

function live(p: MachineProcess | null, processes: Map<number, ObservedProcess>): boolean {
  const row = p ? processes.get(p.pid) : undefined
  return !!row && !row.zombie && row.start === p!.start
}

function descendant(pid: number, root: MachineProcess, processes: Map<number, ObservedProcess>): boolean {
  if (!live(root, processes))
    return false
  const seen = new Set<number>()
  while (pid > 0 && !seen.has(pid)) {
    if (pid === root.pid)
      return true
    seen.add(pid)
    pid = processes.get(pid)?.ppid ?? 0
  }
  return false
}

function family(branch: MachineBranch, processes: Map<number, ObservedProcess>): MachineProcess[] {
  const known = branch.known.filter(p => live(p, processes))
  const roots = [branch.child, ...known].filter((p): p is MachineProcess => !!p && live(p, processes))
  // A reused group leader PID belongs to a different process family.
  const leader = branch.pgid === null ? undefined : processes.get(branch.pgid)
  const sameGroup = !leader || leader.start === branch.child?.start
  return [...processes.values()].filter(p => !p.zombie && (roots.some(root => descendant(p.pid, root, processes)) ||
    (sameGroup && branch.pgid !== null && p.pgid === branch.pgid))).map(({ pid, start }) => ({ pid, start }))
}

function sweep({ state, processes }: Context): void {
  state.tickets = state.tickets.filter(t => live(t.owner, processes))
  for (const lease of state.holders) {
    for (const branch of lease.branches)
      branch.known = family(branch, processes)
    lease.branches = lease.branches.filter(b => !((b.finished || !live(b.owner, processes)) && b.known.length === 0))
  }
  state.holders = state.holders.filter(l => l.branches.length > 0)
  state.tickets = state.tickets.filter(t => !t.parentLease || state.holders.some(l => l.id === t.parentLease && l.branches.some(b => b.id === t.parentBranch)))
}

function transact<T>(stateDir: string, fn: (ctx: Context) => T): T {
  if (process.platform !== 'darwin')
    throw new Error('claude-macos machine gate is supported only on macOS')
  const dir = join(stateDir, 'machine-v1')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // Never unlink this inode: every contender must lock the same open-file description.
  const fd = openSync(join(dir, 'transaction.lock'), 'a+', 0o600)
  try {
    const deadline = Date.now() + 10000
    for (;;) {
      const lock = spawnSync('/usr/bin/lockf', ['-s', '-t', '0', '3'], { stdio: ['ignore', 'ignore', 'pipe', fd], timeout: 5000 })
      if (lock.status === 0)
        break
      if (lock.status !== 75 || Date.now() > deadline)
        throw new Error(`Cannot lock machine gate: ${lock.stderr?.toString().trim() || lock.error?.message || lock.status}`)
      sleepSync(10)
    }
    const file = join(dir, 'state.json')
    const state: unknown = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: 1, sequence: 0, tickets: [], holders: [] }
    if (!validState(state))
      throw new Error('Invalid machine gate state')
    const ctx = { state, processes: inspect() }
    sweep(ctx)
    const result = fn(ctx)
    const temp = join(dir, `state-${process.pid}-${randomUUID()}.tmp`)
    const writeFd = openSync(temp, 'wx', 0o600)
    try {
      writeFileSync(writeFd, JSON.stringify(state))
      fsyncSync(writeFd)
    }
    finally {
      closeSync(writeFd)
    }
    renameSync(temp, file)
    const dirFd = openSync(dir, 'r')
    try {
      fsyncSync(dirFd)
    }
    finally {
      closeSync(dirFd)
    }
    return result
  }
  finally {
    closeSync(fd)
  }
}

const ordered = (tickets: MachineTicket[]) => [...tickets].sort((a, b) => (a.priority === 'gate' ? 0 : 1) - (b.priority === 'gate' ? 0 : 1) || a.order - b.order || a.id.localeCompare(b.id))
function self(processes: Map<number, ObservedProcess>): MachineProcess {
  const p = processes.get(process.pid)!
  return { pid: p.pid, start: p.start }
}

export function enqueueMachineTicket(stateDir: string, config: QueueConfig, input: {
  queue: string
  cwd: string
  command: string
  priority: Priority
  slots?: number
  held?: string
}): MachineTicket {
  return transact(stateDir, ({ state, processes }) => {
    requireOpen(state)
    const token = input.held?.split('/')
    const lease = token?.length === 2 ? state.holders.find(l => l.id === token[0] && !l.cancelRequested) : undefined
    // Completion of the direct child does not end its retained work family. An
    // orphan descendant can prove membership through a live, start-validated
    // known process even after its original PPID chain has been reparented.
    const branch = lease?.branches.find(b => b.id === token![1] && (
      (b.child && descendant(process.pid, b.child, processes)) ||
      b.known.some(member => descendant(process.pid, member, processes))
    ))
    const cap = config.lanes.find(l => l.id === input.queue)?.slots ?? config.queues[input.queue] ?? 1
    const ticket: MachineTicket = { id: randomUUID(), queue: input.queue, owner: self(processes), cwd: input.cwd, command: input.command, priority: input.priority, createdAt: Date.now(), order: state.sequence++, laneSlots: Math.min(cap, input.slots && input.slots > 0 ? Math.floor(input.slots) : cap), parentLease: branch ? lease!.id : null, parentBranch: branch?.id ?? null }
    state.tickets.push(ticket)
    return ticket
  })
}

export function claimMachineTicket(stateDir: string, config: QueueConfig, ticketId: string): {
  leaseId: string
  branchId: string
  slot: number
} | null {
  return transact(stateDir, ({ state, processes }) => {
    requireOpen(state)
    const ticket = state.tickets.find(t => t.id === ticketId)
    if (!ticket || !live(ticket.owner, processes))
      return null
    const branch: MachineBranch = { id: randomUUID(), parent: ticket.parentBranch, owner: ticket.owner, child: null, pgid: null, known: [], finished: false }
    if (ticket.parentLease) {
      const lease = state.holders.find(l => l.id === ticket.parentLease)
      if (!lease || lease.cancelRequested || lease.branches.some(b => b.parent === ticket.parentBranch))
        return null
      if (ordered(state.tickets.filter(t => t.parentLease === ticket.parentLease && t.parentBranch === ticket.parentBranch))[0]?.id !== ticketId)
        return null
      lease.branches.push(branch)
      state.tickets = state.tickets.filter(t => t !== ticket)
      return { leaseId: lease.id, branchId: branch.id, slot: lease.slot }
    }
    const eligible = ordered(state.tickets.filter(t => !t.parentLease)).find(t => state.holders.filter(l => l.queue === t.queue).length < Math.min(t.laneSlots, config.lanes.find(l => l.id === t.queue)?.slots ?? config.queues[t.queue] ?? 1))
    if (eligible?.id !== ticketId || state.holders.length >= config.machineSlots)
      return null
    const used = new Set(state.holders.map(l => l.slot))
    let slot = 0
    while (used.has(slot))
      slot++
    const lease: MachineLease = { id: randomUUID(), queue: ticket.queue, slot, owner: ticket.owner, child: null, cwd: ticket.cwd, command: ticket.command, priority: ticket.priority, acquiredAt: Date.now(), branches: [branch], cancelRequested: false, output: null }
    state.holders.push(lease)
    state.tickets = state.tickets.filter(t => t !== ticket)
    return { leaseId: lease.id, branchId: branch.id, slot }
  })
}

export function registerMachineChild(stateDir: string, leaseId: string, branchId: string, pid: number): void {
  transact(stateDir, ({ state, processes }) => {
    const lease = state.holders.find(l => l.id === leaseId)
    const branch = lease?.branches.find(b => b.id === branchId)
    const child = processes.get(pid)
    if (!lease || lease.cancelRequested || !branch || !child || child.ppid !== process.pid || child.pgid !== pid || branch.owner.pid !== process.pid)
      throw new Error('Machine lease lost before command launch')
    branch.child = { pid: child.pid, start: child.start }
    branch.pgid = child.pgid
    branch.known = [branch.child]
    if (branch.parent === null)
      lease.child = branch.child
  })
}

export function heartbeatMachineLease(stateDir: string, leaseId: string, output?: OutputProgress): boolean {
  return transact(stateDir, ({ state }) => {
    const lease = state.holders.find(l => l.id === leaseId)
    if (lease && output)
      lease.output = output
    return !lease || lease.cancelRequested
  })
}
/** Complete only this invocation; orphan work retains admission until its entire family exits. */
export function finishMachineBranch(stateDir: string, leaseId: string, branchId: string): boolean {
  return transact(stateDir, ctx => {
    const lease = ctx.state.holders.find(l => l.id === leaseId)
    const branch = lease?.branches.find(b => b.id === branchId)
    if (branch)
      branch.finished = true
    sweep(ctx)
    return !ctx.state.holders.some(l => l.id === leaseId && l.branches.some(b => b.id === branchId))
  })
}

export function machineGateSnapshot(stateDir: string, config: QueueConfig): MachineSnapshot {
  return transact(stateDir, ({ state }) => ({ shutdown: state.shutdown === true, holders: state.holders, tickets: ordered(state.tickets), machineSlots: config.machineSlots }))
}

export function cancelMachineTicket(stateDir: string, ticketId: string): {
  ok: boolean
  reason?: string
} {
  return transact(stateDir, ({ state }) => { const n = state.tickets.length; state.tickets = state.tickets.filter(t => t.id !== ticketId); return n === state.tickets.length ? { ok: false, reason: 'No waiting ticket' } : { ok: true }; })
}

export function machineTicketExists(stateDir: string, ticketId: string): boolean { return transact(stateDir, ({ state }) => state.tickets.some(t => t.id === ticketId)); }
export function moveMachineTicket(stateDir: string, ticketId: string, where: MoveDirection): {
  ok: boolean
  reason?: string
  note?: string
} {
  return transact(stateDir, ({ state }) => {
    if (!['top', 'up', 'down'].includes(where))
      return { ok: false, reason: 'Invalid direction' }
    const ticket = state.tickets.find(t => t.id === ticketId)
    if (!ticket)
      return { ok: false, reason: 'No waiting ticket' }
    const tier = ordered(state.tickets.filter(t => t.priority === ticket.priority && t.parentLease === ticket.parentLease && t.parentBranch === ticket.parentBranch))
    const at = tier.indexOf(ticket)
    const next = where === 'top' ? 0 : where === 'up' ? Math.max(0, at - 1) : Math.min(tier.length - 1, at + 1)
    tier.splice(at, 1)
    tier.splice(next, 0, ticket)
    const keys = tier.map(t => t.order).sort((a, b) => a - b)
    tier.forEach((t, i) => { t.order = keys[i]!; })
    return { ok: true }
  })
}

export function stopMachineHolder(stateDir: string, leaseId: string, opts?: {
  expectedPid?: number | null
  expectedCommand?: string | null
  graceMs?: number
}): {
  ok: boolean
  reason?: string
  stopped?: number
  killed?: number
} {
  const found = transact(stateDir, ({ state }) => {
    const lease = state.holders.find(l => l.id === leaseId)
    if (!lease)
      return null
    if (opts?.expectedPid != null && opts.expectedPid !== lease.owner.pid)
      return null
    if (opts?.expectedCommand != null && opts.expectedCommand !== lease.command)
      return null
    lease.cancelRequested = true
    return lease
  })
  if (!found)
    return { ok: false, reason: 'Holder changed or no longer exists' }
  let stopped = 0, killed = 0
  const signal = (sig: NodeJS.Signals) => transact(stateDir, ({ state, processes }) => {
    const lease = state.holders.find(l => l.id === leaseId)
    if (!lease)
      return 0
    const members = new Map<number, MachineProcess>()
    for (const b of lease.branches)
      for (const p of family(b, processes))
        members.set(p.pid, p)
    // Signal each owned POSIX group atomically, then retained descendants that changed groups.
    const groups = new Set(lease.branches.map(b => b.pgid).filter((pgid): pgid is number => pgid !== null && [...members.keys()].some(pid => processes.get(pid)?.pgid === pgid)))
    for (const pgid of groups) {
      try {
        process.kill(-pgid, sig)
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
          throw error
      }
    }
    for (const p of [...members.values()].reverse()) {
      try {
        process.kill(p.pid, sig)
      }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH')
          throw e
      }
    }
    return members.size
  })
  stopped = signal('SIGTERM')
  const deadline = Date.now() + (opts?.graceMs ?? 3000)
  while (Date.now() < deadline) {
    const n = transact(stateDir, ({ state, processes }) => state.holders.find(l => l.id === leaseId)?.branches.reduce((n, b) => n + family(b, processes).length, 0) ?? 0)
    if (!n)
      return { ok: true, stopped, killed }
    sleepSync(30)
  }
  killed = signal('SIGKILL')
  const until = Date.now() + 3000
  while (Date.now() < until) {
    if (signalCheck() === 0)
      return { ok: true, stopped, killed }
    sleepSync(30)
  }
  return { ok: false, reason: 'Work family is still alive; lease retained', stopped, killed }
  function signalCheck() { return transact(stateDir, ({ state, processes }) => state.holders.find(l => l.id === leaseId)?.branches.reduce((n, b) => n + family(b, processes).length, 0) ?? 0); }
}


function requireOpen(state: State): void {
  if (state.shutdown) throw new Error('Machine gate is closed; run explicit setup to reopen')
}

/** Atomically disable new admissions before uninstall; the state and lock inode must remain. */
export function closeMachineGate(stateDir: string): boolean {
  return transact(stateDir, ({ state }) => {
    if (state.holders.length > 0 || state.tickets.length > 0) return false
    state.shutdown = true
    return true
  })
}

/** Called by explicit setup only. Never clear ownership to reopen an incompatible live gate. */
export function reopenMachineGate(stateDir: string): boolean {
  return transact(stateDir, ({ state }) => {
    if (state.holders.length > 0 || state.tickets.length > 0) return false
    state.shutdown = false
    return true
  })
}
