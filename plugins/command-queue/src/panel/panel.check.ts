import { defineCheck } from 'orca/testing'
import { summarizeCapacity } from '../core/capacity.ts'
import { DEFAULT_CONFIG, DEFAULT_LANES } from '../core/config.ts'
import type { HostSnapshot, OutputProgress, QueueConfig, QueueGroupSnapshot, QueueHolder, QueueWaiter } from '../core/types.ts'
import type { PanelStatePayload } from '../protocol.ts'

// Mock fleet for listing screenshots: `orca plugin shot . --scenario <name>` draws the panel from this data only.
const NOW = Date.now()
const MIN = 60_000
const GB_KB = 1024 * 1024

const machine = (cores: number, load1: number, availGb: number, totalGb: number, swapUsedGb = 0, swapTotalGb = 0) => ({
  cores,
  cpuPct: Math.round((load1 / cores) * 100),
  load1,
  memAvailKb: availGb * GB_KB,
  memTotalKb: totalGb * GB_KB,
  swapTotalKb: swapTotalGb * GB_KB,
  swapFreeKb: (swapTotalGb - swapUsedGb) * GB_KB,
})

const hosts: HostSnapshot[] = [
  { hostId: 'local', hostName: 'dev-laptop', platform: 'darwin', kind: 'local', connected: true, lastSeenAt: NOW, machine: machine(12, 7.4, 9, 32, 3, 8) },
  {
    hostId: 'ssh:build-box', hostName: 'build-box', platform: 'linux', kind: 'ssh', connected: true, connectionMode: 'tunnel',
    tunnelState: 'connected', sshTarget: 'build-box', remotePort: 47123, lastSeenAt: NOW, machine: machine(32, 18.2, 41, 128, 2, 16),
  },
  {
    hostId: 'ssh:shop-web.devpod', hostName: 'shop-web.devpod', platform: 'linux', kind: 'ssh', connected: true, connectionMode: 'direct',
    directUrl: 'http://host.docker.internal:47100', sshTarget: 'shop-web.devpod', lastSeenAt: NOW, machine: machine(8, 5.1, 6, 16),
  },
]

const host = (id: string) => hosts.find((h) => h.hostId === id)!

const progress = (done: number, total: number, failed: number, lastLine: string): OutputProgress => ({
  ts: NOW - 2000,
  lastLine,
  lines: done * 3,
  pct: Math.round((done / total) * 100),
  done,
  total,
  passed: done - failed,
  failed,
})

let pid = 41200
const holder = (
  hostId: string, queue: string, slot: number, workspace: string, branch: string, command: string,
  ageMin: number, output: OutputProgress | null, extra: Partial<QueueHolder> = {},
): QueueHolder => ({
  id: `${hostId}:${queue}:${slot}`, hostId, hostName: host(hostId).hostName, queue, slot, pid: pid++,
  cwd: `/home/dev/code/${workspace}`, workspaceId: `ws-${workspace}`, workspaceName: workspace, branch, command, priority: 'normal',
  acquiredAt: NOW - ageMin * MIN, ageMs: ageMin * MIN, state: 'busy', cpuPct: 180 + slot * 35, memKb: (900 + slot * 400) * 1024,
  output, stalled: false, source: 'broker', ...extra,
})

const waiter = (
  hostId: string, queue: string, rank: number, workspace: string, branch: string, command: string, waitedMin: number,
  extra: Partial<QueueWaiter> = {},
): QueueWaiter => ({
  ticket: `${queue}-${rank}-${hostId}`, hostId, hostName: host(hostId).hostName, queue, pid: pid++,
  cwd: `/home/dev/code/${workspace}`, workspaceId: `ws-${workspace}`, workspaceName: workspace, branch, command, priority: 'normal', rank: rank - 1,
  enqueuedAt: NOW - waitedMin * MIN, waitedMs: waitedMin * MIN, source: 'broker', ...extra,
})

const pool = (queue: string, slots: number, holders: QueueHolder[], waiters: QueueWaiter[]): QueueGroupSnapshot => ({
  bucket: `all:${queue}`, queue, poolKind: 'all', poolId: 'all', poolName: 'All hosts', hostId: null, hostName: null,
  slots, slotsSource: 'config', holders, waiters,
})

const queues: QueueGroupSnapshot[] = [
  pool('tests', 3, [
    holder('local', 'tests', 0, 'checkout-coupons', 'feat/checkout-coupons', 'pnpm test', 4,
      progress(412, 640, 0, '✓ src/checkout/coupon.test.ts (38 tests) 412ms')),
    holder('ssh:build-box', 'tests', 1, 'refund-rounding', 'fix/refund-rounding', 'uv run pytest', 7,
      progress(1180, 1530, 2, 'tests/payments/test_refunds.py::test_partial_refund FAILED')),
    holder('ssh:shop-web.devpod', 'tests', 2, 'upgrade-react', 'chore/upgrade-react', 'pnpm typecheck', 9,
      { ts: NOW - 8 * MIN, lastLine: 'Checking 412 files', lines: 3, pct: null, done: null, total: null, passed: null, failed: null }, { stalled: true, cpuPct: 4 }),
  ], [
    waiter('ssh:build-box', 'tests', 1, 'webhooks-v2', 'feat/webhooks-v2', 'go test ./...', 1, { prioritized: true }),
    waiter('local', 'tests', 2, 'bulk-export', 'feat/bulk-export', 'pnpm test', 2),
  ]),
  pool('e2e', 1, [
    holder('local', 'e2e', 0, 'checkout-coupons', 'feat/checkout-coupons', 'pnpm test:e2e', 6,
      progress(37, 58, 1, '[37/58] ✘ [chromium] › tests/checkout.spec.ts:48:3 › applies a coupon')),
  ], [
    waiter('ssh:shop-web.devpod', 'e2e', 1, 'release-2.14', 'release/2.14', 'pnpm test:e2e', 3, { priority: 'gate', prioritized: true }),
  ]),
  pool('docker-build', 1, [
    holder('ssh:build-box', 'docker-build', 0, 'shop-api main', 'main', 'docker build -t shop-api .', 2,
      { ts: NOW - 1500, lastLine: '#12 [build 6/9] RUN pnpm install --frozen-lockfile', lines: 214, pct: null, done: null, total: null, passed: null, failed: null }),
  ], []),
]

const WORKSPACES = [
  ['release-2.14', 'shop-web'], ['webhooks-v2', 'shop-api'], ['checkout-coupons', 'shop-web'], ['bulk-export', 'shop-admin'],
  ['refund-rounding', 'shop-api'], ['upgrade-react', 'shop-web'], ['invoice-pdf', 'shop-api'],
].map(([name, project]) => ({ id: `ws-${name}`, name: name!, project: project! }))

const config: QueueConfig = {
  ...DEFAULT_CONFIG,
  hostScope: 'shared',
  lanes: [
    ...DEFAULT_LANES.map((lane) => (lane.id === 'tests' ? { ...lane, slots: 3 } : lane)),
    { id: 'docker-build', slots: 1, commands: ['docker build', 'docker compose build'], description: 'Container image builds' },
  ],
  lightCommands: ['pnpm build:docs', 'pnpm lint:changed'],
  // The last one is on a host that is not connected, so Orca does not list it.
  priorityWorkspaces: [...WORKSPACES.slice(0, 3), { id: 'ws-away', name: 'nightly-import' }].map(({ id, name }) => ({ id, name })),
  hostGroups: [{ id: 'staging', name: 'Staging', hostIds: ['ssh:build-box', 'ssh:shop-web.devpod'] }],
  sshHosts: [
    { id: 'ssh:build-box', name: 'build-box', sshTarget: 'build-box', remotePort: 47123, enabled: true, platform: 'linux', installedHooks: ['claude', 'codex'] },
    {
      id: 'ssh:shop-web.devpod', name: 'shop-web.devpod', sshTarget: 'shop-web.devpod', remotePort: 47124, connectionMode: 'direct',
      directUrl: 'http://host.docker.internal:47100', enabled: true, platform: 'linux', installedHooks: ['claude'],
    },
  ],
}

type Tab = NonNullable<PanelStatePayload['focusTab']>
const state = (focusTab: Tab, change: { hosts?: HostSnapshot[]; queues?: QueueGroupSnapshot[]; config?: Partial<QueueConfig> } = {}): PanelStatePayload => {
  const status = {
    protocol: 1 as const, hostScope: 'shared' as const, updatedAt: NOW, brokerUrl: 'http://127.0.0.1:47100', machine: hosts[0]!.machine!,
    hosts: change.hosts ?? hosts, queues: change.queues ?? queues,
  }
  const cfg = { ...config, ...change.config }
  return {
    status,
    config: cfg,
    capacity: summarizeCapacity(status, cfg),
    workspaces: WORKSPACES,
    workspaceErrors: [],
    install: {
      launcher: { installed: true, outdated: false, path: '~/.agents/bin/command-queue' },
      skill: { installed: true, path: '~/.claude/skills/command-queue' },
      hooks: (['claude', 'codex', 'antigravity'] as const).map((agent) => ({ agent, file: `~/.${agent}/settings.json`, installed: agent !== 'antigravity', outdated: false })),
      cliBundleExists: true,
      brokerUrl: 'http://127.0.0.1:47100',
      brokerPort: 47100,
    },
    note: null,
    focusTab,
  }
}

const scenario = (tab: Tab, theme: 'light' | 'dark', change?: Parameters<typeof state>[1]) => ({
  theme,
  requests: { 'state.get': state(tab, change), 'state.refresh': state(tab, change) },
})

const [laptop, buildBox, devpod] = hosts as [HostSnapshot, HostSnapshot, HostSnapshot]

export default defineCheck({
  queue: scenario('queue', 'dark'),
  'queue-light': scenario('queue', 'light'),
  // The devpod is offline with an old reading, and no lane has a run.
  'queue-idle': scenario('queue', 'dark', {
    queues: [],
    hosts: [laptop, buildBox, { ...devpod, connected: false, connectionMode: 'tunnel', tunnelState: 'error', tunnelError: 'ssh: connection timed out', lastSeenAt: NOW - 6 * MIN }],
  }),
  'queue-low-memory': scenario('queue', 'dark', { hosts: [laptop, { ...buildBox, machine: machine(32, 18.2, 2, 128, 9, 16) }, devpod] }),
  priority: scenario('priority', 'dark'),
  'priority-empty': scenario('priority', 'dark', { config: { priorityWorkspaces: [] } }),
  hosts: scenario('hosts', 'dark'),
  settings: scenario('settings', 'dark'),
})
