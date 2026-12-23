export type HostScope = 'per-host' | 'grouped' | 'shared'
export type Priority = 'gate' | 'normal'
export type MoveDirection = 'top' | 'up' | 'down'
export type HolderState = 'busy' | 'idle' | 'unknown' | 'orphan'
export type SshConnectionMode = 'auto' | 'direct' | 'tunnel'

export type QueueLane = {
  /** Stable lane identifier, e.g. `tests`, `e2e`, `db-migrate`, `docker`. */
  id: string
  /** Concurrent slots allowed in this lane (per host, per group, or globally depending on scope). */
  slots: number
  /** Word-prefix commands routed to this lane (e.g. `pnpm verify`, `docker build`). */
  commands: string[]
  /** Built-in classifier category bound to this lane, if any. */
  builtin?: 'tests' | 'e2e'
  /** Optional human-readable description shown in the panel. */
  description?: string
}

export type HostGroupConfig = {
  /** Stable group identifier, e.g. `staging-db`, `ci-cluster`. */
  id: string
  /** Display name in the UI. */
  name: string
  /** Member host IDs (`local`, `ssh:<id>`, ...). Hosts in the same group share one queue per lane. */
  hostIds: string[]
  /** Optional per-lane slot overrides applied to this group in `grouped` mode. */
  slots?: Record<string, number>
}

export type SshHostConfig = {
  /** Stable identifier, e.g. `ssh:devbox` (matches Orca `hostId` when discovered). */
  id: string
  /** Display name in the UI. */
  name: string
  /** SSH destination passed to `ssh`, e.g. `devbox` or `ubuntu@10.0.0.5 -p 2222`. */
  sshTarget: string
  /** Loopback port opened on the remote host via `ssh -R 127.0.0.1:<remotePort>:127.0.0.1:<brokerPort>` (`0` = auto dynamic port). */
  remotePort: number
  /** How this remote host reaches the coordinator broker: `auto` prefers direct HTTP, falling back to a dynamic SSH tunnel. */
  connectionMode?: SshConnectionMode
  /** Direct broker URL reachable from this remote host without an SSH tunnel (e.g. `http://host.docker.internal:47830`). */
  directUrl?: string
  /** Whether the plugin should keep a reverse tunnel open for this host (when not using direct mode). */
  enabled: boolean
  /** Optional per-host lane slot overrides used when this host runs independently. */
  slots?: Record<string, number>
  /** Detected or configured platform on the remote host. */
  platform?: 'linux' | 'darwin' | 'win32' | 'unknown'
  /** Home directory detected on the remote host (e.g. `/home/node`). */
  remoteHome?: string
  /** Epoch ms when the remote CLI bundle was last deployed to this host. */
  remoteSetupAt?: number
  /** Agent hooks installed on this remote host (`claude`, `codex`, `antigravity`). */
  installedHooks?: ('claude' | 'codex' | 'antigravity')[]
}

export type QueueConfig = {
  hostScope: HostScope
  /** Dynamic queue lanes with their slot counts and mapped command prefixes. */
  lanes: QueueLane[]
  /** Command prefixes explicitly exempted from queueing across all lanes. */
  lightCommands: string[]
  /** Derived slot map (`lane.id -> lane.slots`) kept in sync for backward compatibility. */
  queues: Record<string, number>
  /** Named host groups whose members share queues when `hostScope === 'grouped'`. */
  hostGroups: HostGroupConfig[]
  /** Minimum free memory in MB required before claiming slot 1 or higher (slot 0 always admits). */
  minFreeMb: number
  /** Minutes with no stdout/stderr output before a running command is flagged as stalled (0 disables). */
  stallMinutes: number
  /** Default wait timeout in minutes (0 = wait indefinitely). */
  timeoutMinutes: number
  /** When true, Orca's `agent.tool.before` hook rewrites heavy Claude Code commands in place. */
  autoRewriteClaude: boolean
  /** Bind address for the plugin's coordinator HTTP broker (`127.0.0.1` for local + SSH reverse tunnels). */
  brokerBind: string
  /** Preferred broker port (0 picks an ephemeral port and writes it to `broker.json`). */
  brokerPort: number
  /** Registered SSH hosts managed by the plugin. */
  sshHosts: SshHostConfig[]
  /** SSH host IDs explicitly dismissed by the user so auto-discovery does not re-add them. */
  ignoredSshHostIds?: string[]
  /** Workspaces whose new tasks join above the tasks of all other workspaces. The name is kept for a host that is not connected. */
  priorityWorkspaces: { id: string; name: string }[]
}

export type OutputProgress = {
  /** Epoch ms of last received stdout/stderr chunk (0 when no output yet). */
  ts: number
  /** Last non-empty visible line (ANSI stripped). */
  lastLine: string | null
  /** Total lines observed so far. */
  lines: number
  /** Completion percentage 0..100 when detectable from test runner output. */
  pct: number | null
  done: number | null
  total: number | null
  passed: number | null
  failed: number | null
}

export type MachineMetrics = {
  cores: number
  /** Real-time host CPU utilization (0..100%) sampled from `os.cpus()` tick deltas, or null before the first interval. */
  cpuPct?: number | null
  load1: number
  memAvailKb: number | null
  memTotalKb: number | null
  /** Absent from a host with an older CLI; null where the platform does not report swap. */
  swapTotalKb?: number | null
  swapFreeKb?: number | null
}

export type HostCapacity = {
  hostId: string
  hostName: string
  cores: number
  coresUsed: number
  cpuPct: number
  memUsedKb: number | null
  memTotalKb: number | null
  memPct: number | null
  /** The three swap values are null together: no swap on the host, or no reading. */
  swapUsedKb: number | null
  swapTotalKb: number | null
  swapPct: number | null
  /** Too little free memory to start a run in a slot above slot 0. */
  lowMemory: boolean
  /** Epoch ms of the reading when it is too old to describe the host now. */
  staleSince: number | null
}

export type CapacitySummary = {
  slotsBusy: number
  slotsTotal: number
  waiting: number
  minFreeMb: number
  hosts: HostCapacity[]
  /** Hosts in use that have sent no reading. */
  unread: { hostId: string; hostName: string; connected: boolean }[]
}

export type HostSnapshot = {
  hostId: string
  hostName: string
  platform: string
  kind: 'local' | 'ssh'
  connected: boolean
  /** Group ID this host belongs to (when assigned to a HostGroup), or null. */
  groupId?: string | null
  groupName?: string | null
  /** Resolved transport in use for an SSH host (`direct` = no SSH tunnel needed). */
  connectionMode?: 'direct' | 'tunnel'
  directUrl?: string
  tunnelState?: 'connected' | 'connecting' | 'disconnected' | 'error'
  tunnelError?: string | null
  sshTarget?: string
  remotePort?: number
  lastSeenAt: number | null
  machine: MachineMetrics | null
}

export type QueueHolder = {
  id: string
  hostId: string
  hostName: string
  queue: string
  slot: number
  pid: number | null
  cwd: string | null
  workspaceId?: string | null
  workspaceName: string | null
  branch: string | null
  command: string | null
  /** Matched command segment that triggered this lane (shown as the lane item title). */
  matchedCommand?: string | null
  priority: Priority
  acquiredAt: number | null
  ageMs: number | null
  state: HolderState
  cpuPct: number | null
  memKb: number | null
  output: OutputProgress | null
  stalled: boolean
  source: 'broker' | 'local-file'
}

export type QueueWaiter = {
  ticket: string
  hostId: string
  hostName: string
  queue: string
  pid: number | null
  cwd: string | null
  workspaceId?: string | null
  workspaceName: string | null
  branch: string | null
  command: string | null
  /** Matched command segment that triggered this lane (shown as the lane item title). */
  matchedCommand?: string | null
  priority: Priority
  /** Its workspace had priority when this task joined the line. */
  prioritized?: boolean
  rank: number
  enqueuedAt: number
  waitedMs: number
  source: 'broker' | 'local-file'
}

export type QueueGroupSnapshot = {
  /** Bucket identifier: `all:<lane>` in shared mode, `group:<groupId>:<lane>` for a host group, `<hostId>:<lane>` for a single host. */
  bucket: string
  queue: string
  /** Pool owner kind for UI badges and labels. */
  poolKind: 'all' | 'group' | 'host'
  /** Pool identifier (`all`, `group:<id>`, or `<hostId>`). */
  poolId: string
  /** Human-readable pool label (`all hosts`, group name, or host name). */
  poolName: string
  /** Host owning this bucket when `poolKind === 'host'`, otherwise `null`. */
  hostId: string | null
  hostName: string | null
  slots: number
  slotsSource: 'config' | 'env' | 'records' | 'files'
  holders: QueueHolder[]
  waiters: QueueWaiter[]
}

export type FullStatusSnapshot = {
  protocol: 1
  hostScope: HostScope
  updatedAt: number
  brokerUrl: string | null
  machine: MachineMetrics
  hosts: HostSnapshot[]
  queues: QueueGroupSnapshot[]
}

export type BrokerConnectionInfo = {
  url: string
  token: string
  hostId: string
  hostName: string
  pid?: number
  updatedAt: number
}

export type RepoQueueRule = {
  words: string[]
  /** Null means explicitly marked `light`. */
  queue: string | null
}

export type ParsedQueueRules = {
  rules: RepoQueueRule[]
}
