import { resolveMinFreeMb } from './config.ts'
import { memoryAdmits } from './system.ts'
import type { CapacitySummary, FullStatusSnapshot, HostCapacity, HostSnapshot, QueueConfig } from './types.ts'

/** A host in use reports every few seconds, so an older reading says nothing about its load now. */
const STALE_READING_MS = 60_000

const pct = (part: number, whole: number) => Math.min(100, Math.round((part / whole) * 100))

function hostCapacity(host: HostSnapshot, minFreeMb: number, now: number): HostCapacity | null {
  const m = host.machine
  if (!m || !(m.cores > 0)) return null
  const cpuPct = m.cpuPct ?? pct(m.load1, m.cores)
  const memUsedKb = m.memTotalKb && m.memAvailKb !== null ? Math.max(0, m.memTotalKb - m.memAvailKb) : null
  const swapTotalKb = m.swapTotalKb || null
  const swapUsedKb = swapTotalKb && typeof m.swapFreeKb === 'number' ? Math.max(0, swapTotalKb - m.swapFreeKb) : null
  return {
    hostId: host.hostId,
    hostName: host.hostName,
    cores: m.cores,
    coresUsed: (m.cores * cpuPct) / 100,
    cpuPct,
    memUsedKb,
    memTotalKb: m.memTotalKb,
    memPct: memUsedKb !== null && m.memTotalKb ? pct(memUsedKb, m.memTotalKb) : null,
    swapUsedKb,
    swapTotalKb: swapUsedKb === null ? null : swapTotalKb,
    swapPct: swapUsedKb !== null && swapTotalKb ? pct(swapUsedKb, swapTotalKb) : null,
    lowMemory: !memoryAdmits(minFreeMb, m.memAvailKb),
    staleSince: host.lastSeenAt !== null && now - host.lastSeenAt > STALE_READING_MS ? host.lastSeenAt : null,
  }
}

/** Relates slots, CPU, memory and swap in use to their totals. Hosts come fullest first, old readings last. */
export function summarizeCapacity(status: FullStatusSnapshot, config: QueueConfig): CapacitySummary {
  const minFreeMb = resolveMinFreeMb(config)
  const fullness = (h: HostCapacity) => Math.max(h.cpuPct, h.memPct ?? 0)
  const hosts = status.hosts
    .map((h) => hostCapacity(h, minFreeMb, status.updatedAt))
    .filter((h): h is HostCapacity => h !== null)
    .sort(
      (a, b) =>
        Number(a.staleSince !== null) - Number(b.staleSince !== null) ||
        Number(b.lowMemory) - Number(a.lowMemory) ||
        fullness(b) - fullness(a),
    )
  const slotsBusy = status.queues.reduce((n, q) => n + q.holders.length, 0)
  const idleLanes = config.lanes.filter((l) => !status.queues.some((q) => q.queue === l.id))
  const slots = [...status.queues, ...idleLanes].reduce((n, x) => n + x.slots, 0)
  return {
    slotsBusy,
    slotsTotal: Math.max(slots, slotsBusy),
    waiting: status.queues.reduce((n, q) => n + q.waiters.length, 0),
    minFreeMb,
    hosts,
    unread: status.hosts
      .filter((h) => !hosts.some((r) => r.hostId === h.hostId) && config.sshHosts.some((s) => s.id === h.hostId && s.enabled))
      .map(({ hostId, hostName, connected }) => ({ hostId, hostName, connected })),
  }
}
