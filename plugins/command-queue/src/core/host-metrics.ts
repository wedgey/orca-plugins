/**
 * Live CPU, memory and swap of SSH hosts. One `ssh` per host stays open and runs this plugin's own CLI bundle from
 * standard input, so a host needs no run, and no newer CLI, to report.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { normalizeSshHostId, splitSshTargetArgs } from './ssh.ts'
import type { MachineMetrics, SshHostConfig } from './types.ts'

const RETRY_MS = 60_000

/** Only hosts that Orca or a tunnel uses now: a connection can start a devcontainer that the user stopped. */
export const hostsToRead = (hosts: SshHostConfig[], tunnelUp: (id: string) => boolean, orcaHostIds: Set<string>): SshHostConfig[] =>
  hosts.filter(
    (h) =>
      h.enabled && Boolean(h.remoteSetupAt) && h.sshTarget.trim() !== '' && (tunnelUp(h.id) || orcaHostIds.has(normalizeSshHostId(h.id))),
  )

export type HostReading = { machine: MachineMetrics; at: number }

/** Keeps only the known numbers, because a host can send anything. */
function parseReading(line: string): MachineMetrics | null {
  const raw = JSON.parse(line) as Record<string, unknown> | null
  const num = (key: keyof MachineMetrics) => (Number.isFinite(raw?.[key]) ? (raw![key] as number) : null)
  const cores = num('cores')
  if (!cores || cores < 0) return null
  return {
    cores,
    cpuPct: num('cpuPct'),
    load1: num('load1') ?? 0,
    memAvailKb: num('memAvailKb'),
    memTotalKb: num('memTotalKb'),
    swapTotalKb: num('swapTotalKb'),
    swapFreeKb: num('swapFreeKb'),
  }
}

export type HostMetricsReader = {
  /** True when `sync` would open a connection for one of these hosts now. */
  due(hosts: SshHostConfig[]): boolean
  /** Opens a connection to each of these hosts, and closes every other one. Call it often: it also reconnects. */
  sync(hosts: SshHostConfig[]): void
  reading(hostId: string): HostReading | null
  stopAll(): void
}

export function createHostMetricsReader(cliBundle: string, onReading: () => void): HostMetricsReader {
  type Entry = { target: string; proc: ChildProcess | null; retryAt: number; reading: HostReading | null }
  const entries = new Map<string, Entry>()

  const open = (entry: Entry) => {
    entry.retryAt = Infinity
    try {
      const bundle = readFileSync(cliBundle)
      const child = spawn(
        'ssh',
        [
          '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ClearAllForwardings=yes', '-o', 'ControlMaster=no',
          '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
          ...splitSshTargetArgs(entry.target), 'node', '--input-type=module', '-', 'host-metrics',
        ],
        { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
      )
      entry.proc = child
      const closed = () => {
        if (entry.proc !== child) return
        entry.proc = null
        entry.retryAt = Date.now() + RETRY_MS
      }
      let rest = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        const lines = (rest + chunk).split('\n')
        rest = lines.pop()!.slice(-4096)
        for (const line of lines) {
          try {
            const machine = parseReading(line)
            if (!machine) continue
            entry.reading = { machine, at: Date.now() }
            onReading()
          } catch {
            /* a login banner */
          }
        }
      })
      child.on('error', closed)
      child.on('exit', closed)
      child.stdin.on('error', () => undefined)
      child.stdin.end(bundle)
    } catch {
      entry.retryAt = Date.now() + RETRY_MS
    }
  }

  const close = (id: string) => {
    entries.get(id)?.proc?.kill('SIGTERM')
    entries.delete(id)
  }
  const stopAll = () => {
    process.off('exit', stopAll)
    for (const id of [...entries.keys()]) close(id)
  }
  process.on('exit', stopAll)

  return {
    due: (hosts) => hosts.some((h) => Date.now() >= (entries.get(h.id)?.retryAt ?? 0)),
    sync(hosts) {
      for (const [id, entry] of [...entries]) {
        if (!hosts.some((h) => h.id === id && h.sshTarget === entry.target)) close(id)
      }
      for (const host of hosts) {
        let entry = entries.get(host.id)
        if (!entry) entries.set(host.id, (entry = { target: host.sshTarget, proc: null, retryAt: 0, reading: null }))
        if (Date.now() >= entry.retryAt) open(entry)
      }
    },
    reading: (hostId) => entries.get(hostId)?.reading ?? null,
    stopAll,
  }
}
