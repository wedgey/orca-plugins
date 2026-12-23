/**
 * Cross-platform machine metrics, process liveness, CPU/RSS sampling, and process-tree termination.
 * Works on Linux (/proc), macOS (vm_stat + ps), and Windows (os.freemem + taskkill).
 */

import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { HolderState, MachineMetrics } from './types.ts'

const CLOCK_TICKS = 100
export const PROC_ENV = 'COMMAND_QUEUE_PROC'

export function sleepSync(ms: number): void {
  if (ms <= 0) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.floor(ms))
}

export function sleepAsync(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

type Meminfo = Pick<MachineMetrics, 'memTotalKb' | 'memAvailKb'> & { swapTotalKb: number | null; swapFreeKb: number | null }

/** Parses `sysctl -n vm.swapusage`: `total = 2048.00M  used = 1024.00M  free = 1024.00M`. */
export function parseMacSwap(text: string): Pick<Meminfo, 'swapTotalKb' | 'swapFreeKb'> {
  const kb = (key: string) => {
    const m = new RegExp(`${key} = ([\\d.,]+)M`).exec(text)
    return m ? Math.round(Number(m[1]!.replace(',', '.')) * 1024) : null
  }
  return { swapTotalKb: kb('total'), swapFreeKb: kb('free') }
}

/** Reads memory and swap in kB. Windows has no swap reading here. */
export function readMeminfo(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
): Meminfo {
  if (platform === 'linux') {
    try {
      const text = readFileSync(join(env[PROC_ENV] || '/proc', 'meminfo'), 'utf8')
      const kb = (key: string) => {
        const m = new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text)
        return m ? Number(m[1]) : null
      }
      const total = kb('MemTotal')
      const avail = kb('MemAvailable')
      if (total !== null || avail !== null) return { memTotalKb: total, memAvailKb: avail, swapTotalKb: kb('SwapTotal'), swapFreeKb: kb('SwapFree') }
    } catch {
      /* fallback below */
    }
  }
  if (platform === 'darwin') {
    try {
      const out = spawnSync('vm_stat', [], { encoding: 'utf8', timeout: 2000 })
      if (out.status === 0 && out.stdout) {
        const pageMatch = /page size of (\d+) bytes/.exec(out.stdout)
        const pageSize = pageMatch ? Number(pageMatch[1]) : 16384
        const pages = (label: string) => {
          const m = new RegExp(`${label}:\\s+(\\d+)\\.`).exec(out.stdout)
          return m ? Number(m[1]) : 0
        }
        const availBytes = (pages('Pages free') + pages('Pages inactive') + pages('Pages speculative')) * pageSize
        return {
          memTotalKb: Math.round(os.totalmem() / 1024),
          memAvailKb: Math.round(availBytes / 1024),
          ...parseMacSwap(spawnSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8', timeout: 2000 }).stdout ?? ''),
        }
      }
    } catch {
      /* fallback below */
    }
  }
  const total = os.totalmem()
  const free = os.freemem()
  return {
    memTotalKb: total > 0 ? Math.round(total / 1024) : null,
    memAvailKb: free > 0 ? Math.round(free / 1024) : null,
    swapTotalKb: null,
    swapFreeKb: null,
  }
}

export type CpuTotals = { busy: number; total: number }

export function readCpuTotals(cpus: os.CpuInfo[] = os.cpus()): CpuTotals | null {
  if (!cpus || cpus.length === 0) return null
  let busy = 0
  let total = 0
  for (const cpu of cpus) {
    const t = cpu.times
    const b = t.user + t.nice + t.sys + t.irq
    busy += b
    total += b + t.idle
  }
  return total > 0 ? { busy, total } : null
}

export function computeCpuPctDelta(prev: CpuTotals | null, cur: CpuTotals | null): number | null {
  if (!prev || !cur) return null
  const deltaTotal = cur.total - prev.total
  if (deltaTotal <= 0) return null
  const deltaBusy = Math.max(0, cur.busy - prev.busy)
  return Math.max(0, Math.min(100, Math.round((deltaBusy / deltaTotal) * 100)))
}

let prevCpuTotals: CpuTotals | null = readCpuTotals()
let prevCpuSampleAt = Date.now()
let lastCpuPct: number | null = null

export function sampleHostCpuPct(now = Date.now()): number | null {
  const cur = readCpuTotals()
  if (!cur) return lastCpuPct
  if (!prevCpuTotals) {
    prevCpuTotals = cur
    prevCpuSampleAt = now
    return lastCpuPct
  }
  const elapsed = now - prevCpuSampleAt
  if (lastCpuPct !== null && elapsed < 800) {
    return lastCpuPct
  }
  const pct = computeCpuPctDelta(prevCpuTotals, cur)
  if (pct !== null) {
    lastCpuPct = pct
    prevCpuTotals = cur
    prevCpuSampleAt = now
  }
  return lastCpuPct
}

export function readMachineMetrics(env: NodeJS.ProcessEnv = process.env): MachineMetrics {
  const memory = readMeminfo(env)
  return {
    cores: os.availableParallelism(),
    cpuPct: sampleHostCpuPct(),
    load1: Number(os.loadavg()[0]?.toFixed(2) ?? 0),
    ...memory,
  }
}

/** Slot 0 always admits; extra slots require `memAvailKb >= minFreeMb * 1024`. Unknown memory admits. */
export function memoryAdmits(minFreeMb: number, memAvailKb: number | null): boolean {
  if (minFreeMb <= 0 || memAvailKb === null) return true
  return memAvailKb >= minFreeMb * 1024
}

export function pidAlive(pid: number, killFn: typeof process.kill = process.kill): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    killFn(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

/** Field 22 of `/proc/<pid>/stat` (clock ticks since boot) on Linux; null on other platforms. */
export function processStartTime(pid: number, env: NodeJS.ProcessEnv = process.env): number | null {
  if (process.platform !== 'linux') return null
  try {
    const stat = readFileSync(join(env[PROC_ENV] || '/proc', String(pid), 'stat'), 'utf8')
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
    return Number.isFinite(ticks) ? ticks : null
  } catch {
    return null
  }
}

export function isProcessRecordLive(record: { pid?: number | null; startTime?: number | null } | null): boolean {
  if (!record || typeof record.pid !== 'number' || !Number.isInteger(record.pid) || record.pid <= 0) return false
  if (record.startTime !== null && record.startTime !== undefined && process.platform === 'linux') {
    const current = processStartTime(record.pid)
    return current === record.startTime
  }
  return pidAlive(record.pid)
}

export type ProcEntry = { ppid: number; ticks: number; cpuPct?: number; rssKb?: number }

export function snapshotProcLinux(procRoot = '/proc'): Map<number, ProcEntry> | null {
  if (process.platform !== 'linux') return null
  let names: string[]
  try {
    names = readdirSync(procRoot).filter((n) => /^\d+$/.test(n))
  } catch {
    return null
  }
  const map = new Map<number, ProcEntry>()
  for (const name of names) {
    try {
      const stat = readFileSync(join(procRoot, name, 'stat'), 'utf8')
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      const ppid = Number(fields[1])
      const ticks = Number(fields[11]) + Number(fields[12])
      map.set(Number(name), { ppid, ticks })
    } catch {
      /* exited mid-scan */
    }
  }
  return map
}

export function snapshotPsPosix(): Map<number, ProcEntry> | null {
  if (process.platform === 'win32') return null
  try {
    const out = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,pcpu=,rss='], { encoding: 'utf8', timeout: 2500 })
    if (out.status !== 0 || !out.stdout) return null
    const map = new Map<number, ProcEntry>()
    for (const line of out.stdout.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+([\d.,]+)\s+(\d+)/.exec(line)
      if (!m) continue
      map.set(Number(m[1]), {
        ppid: Number(m[2]),
        ticks: 0,
        cpuPct: Number((m[3] ?? '0').replace(',', '.')),
        rssKb: Number(m[4]),
      })
    }
    return map
  } catch {
    return null
  }
}

export function treePids(snapshot: Map<number, ProcEntry> | null, root: number): number[] | null {
  if (!snapshot?.has(root)) return null
  const seen = new Set<number>([root])
  const stack = [root]
  while (stack.length > 0) {
    const pid = stack.pop()!
    for (const [child, info] of snapshot) {
      if (info.ppid === pid && !seen.has(child)) {
        seen.add(child)
        stack.push(child)
      }
    }
  }
  return [...seen]
}

export function treeMemKbLinux(snapshot: Map<number, ProcEntry> | null, root: number, procRoot = '/proc'): number | null {
  const pids = treePids(snapshot, root)
  if (!pids) return null
  let total: number | null = null
  for (const pid of pids) {
    try {
      const text = readFileSync(join(procRoot, String(pid), 'status'), 'utf8')
      const m = /^VmRSS:\s+(\d+)/m.exec(text)
      if (m) total = (total ?? 0) + Number(m[1])
    } catch {
      /* exited */
    }
  }
  return total
}

export type ActivitySample = {
  state: HolderState
  cpuPct: number | null
  memKb: number | null
}

/** Samples CPU% and RSS for a list of root PIDs. Uses `/proc` delta on Linux, `ps` on macOS, null on Windows. */
export function sampleProcesses(pids: number[], gapMs = 400): Map<number, ActivitySample> {
  const results = new Map<number, ActivitySample>()
  const unique = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))]
  if (unique.length === 0) return results

  if (process.platform === 'linux') {
    const a = snapshotProcLinux()
    sleepSync(gapMs)
    const b = snapshotProcLinux()
    for (const root of unique) {
      const listB = treePids(b, root)
      if (!a || !b || !listB) {
        results.set(root, { state: 'unknown', cpuPct: null, memKb: null })
        continue
      }
      let deltaTicks = 0
      let hadBefore = false
      for (const pid of listB) {
        const before = a.get(pid)
        const after = b.get(pid)
        if (before && after) {
          hadBefore = true
          deltaTicks += Math.max(0, after.ticks - before.ticks)
        }
      }
      const cpuPct = hadBefore && gapMs > 0 ? Math.round((deltaTicks / CLOCK_TICKS / (gapMs / 1000)) * 100) : null
      const state: HolderState = !hadBefore ? 'unknown' : deltaTicks === 0 ? 'idle' : 'busy'
      results.set(root, { state, cpuPct, memKb: treeMemKbLinux(b, root) })
    }
    return results
  }

  if (process.platform !== 'win32') {
    const snap = snapshotPsPosix()
    for (const root of unique) {
      const list = treePids(snap, root)
      if (!snap || !list) {
        results.set(root, { state: 'unknown', cpuPct: null, memKb: null })
        continue
      }
      let cpu = 0
      let rss = 0
      for (const pid of list) {
        const info = snap.get(pid)
        cpu += info?.cpuPct ?? 0
        rss += info?.rssKb ?? 0
      }
      const cpuPct = Math.round(cpu)
      results.set(root, { state: cpuPct === 0 ? 'idle' : 'busy', cpuPct, memKb: rss })
    }
    return results
  }

  for (const root of unique) {
    results.set(root, { state: pidAlive(root) ? 'busy' : 'unknown', cpuPct: null, memKb: null })
  }
  return results
}

/** Finds processes currently holding an open fd to `file` (Linux `/proc` only). */
export function lockHoldersLinux(file: string): number[] {
  if (process.platform !== 'linux') return []
  let target: string
  let pids: string[]
  try {
    target = realpathSync(file)
    pids = readdirSync('/proc').filter((n) => /^\d+$/.test(n))
  } catch {
    return []
  }
  return pids.map(Number).filter((pid) => {
    try {
      const fds = readdirSync(`/proc/${pid}/fd`)
      return fds.some((fd) => {
        try {
          return readlinkSync(`/proc/${pid}/fd/${fd}`) === target
        } catch {
          return false
        }
      })
    } catch {
      return false
    }
  })
}

/** Terminates a process and its entire descendant tree across Linux, macOS, and Windows. */
export function stopProcessTree(rootPid: number, graceMs = 5000): { ok: boolean; stopped: number; killed: number } {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return { ok: false, stopped: 0, killed: 0 }
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/PID', String(rootPid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    return { ok: res.status === 0 || !pidAlive(rootPid), stopped: 1, killed: 1 }
  }
  const snap = process.platform === 'linux' ? snapshotProcLinux() : snapshotPsPosix()
  const pids = treePids(snap, rootPid) ?? [rootPid]
  const tree = pids.map((pid) => ({ pid, start: processStartTime(pid) }))
  const send = (sig: NodeJS.Signals, list: { pid: number }[]) => {
    for (const item of list) {
      try {
        process.kill(item.pid, sig)
      } catch {
        /* already gone */
      }
    }
  }
  const alive = () =>
    tree.filter((item) =>
      item.start !== null ? processStartTime(item.pid) === item.start : pidAlive(item.pid),
    )
  send('SIGTERM', tree)
  const deadline = Date.now() + graceMs
  while (alive().length > 0 && Date.now() < deadline) sleepSync(100)
  const stubborn = alive()
  send('SIGKILL', stubborn)
  return { ok: true, stopped: tree.length, killed: stubborn.length }
}
