import os from 'node:os'
import { machineGateSnapshot, stopMachineHolder } from './machine-gate.ts'
import { isStalled } from './output.ts'
import { sampleProcesses } from './system.ts'
import type { QueueConfig, QueueGroupSnapshot } from './types.ts'

/** Projects the authoritative machine gate into the existing panel protocol. */
export function snapshotMachineQueues(opts: {
  stateDir: string
  config: QueueConfig
  sampleCpu?: boolean
}): QueueGroupSnapshot[] {
  const { holders, tickets } = machineGateSnapshot(opts.stateDir, opts.config)
  const now = Date.now()
  const hostName = os.hostname()
  const samples = opts.sampleCpu ? sampleProcesses(holders.map(h => h.child?.pid ?? h.owner.pid), 0) : new Map()
  const names = new Set([...holders.map(h => h.queue), ...tickets.map(t => t.queue)])
  return [...names].sort().map(queue => ({
    bucket: `local:${queue}`,
    queue,
    poolKind: 'host',
    poolId: 'local',
    poolName: hostName,
    hostId: 'local',
    hostName,
    slots: Math.min(opts.config.machineSlots, opts.config.queues[queue] ?? 1),
    slotsSource: 'config',
    holders: holders.filter(h => h.queue === queue).map(h => {
      const sample = samples.get(h.child?.pid ?? h.owner.pid)
      return {
        id: h.id, hostId: 'local', hostName, queue, slot: h.slot, pid: h.owner.pid,
        cwd: h.cwd, workspaceName: null, branch: null, command: h.command,
        priority: h.priority, acquiredAt: h.acquiredAt, ageMs: now - h.acquiredAt,
        state: sample?.state ?? 'unknown', cpuPct: sample?.cpuPct ?? null, memKb: sample?.memKb ?? null,
        output: h.output, stalled: isStalled(h.output, h.acquiredAt, opts.config.stallMinutes, now),
        source: 'local-file',
      }
    }),
    waiters: tickets.filter(t => t.queue === queue).map((t, rank) => ({
      ticket: t.id, hostId: 'local', hostName, queue, pid: t.owner.pid, cwd: t.cwd,
      workspaceName: null, branch: null, command: t.command, priority: t.priority,
      rank, enqueuedAt: t.createdAt, waitedMs: now - t.createdAt, source: 'local-file',
    })),
  }))
}

export function stopMachineSlot(stateDir: string, config: QueueConfig, queue: string, slot: number,
  options?: { expectedPid?: number | null; expectedCommand?: string | null },
): { ok: boolean; reason?: string } {
  const holder = machineGateSnapshot(stateDir, config).holders.find(h => h.queue === queue && h.slot === slot)
  if (!holder) return { ok: false, reason: 'No matching machine lease' }
  // Lease UUID, rather than a slot number alone, fences a late stop from killing a successor.
  return stopMachineHolder(stateDir, holder.id, options)
}
