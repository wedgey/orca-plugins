import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { CONFIG_ENV, mergeQueueConfigs, parseQueueConfig, REPO_CONFIGS } from './classify.ts'
import { resolveHome, resolvePaths } from './paths.ts'
import type {
  HostGroupConfig,
  HostScope,
  ParsedQueueRules,
  QueueConfig,
  QueueLane,
  RepoQueueRule,
  SshHostConfig,
} from './types.ts'

export const SLOTS_ENV_PREFIX = 'COMMAND_QUEUE_SLOTS_'
export const MIN_FREE_ENV = 'COMMAND_QUEUE_MIN_FREE_MB'

export const DEFAULT_LANES: QueueLane[] = [
  {
    id: 'tests',
    slots: 2,
    commands: [],
    builtin: 'tests',
    description: 'Unit/integration test suites, typechecks, and full builds',
  },
  {
    id: 'e2e',
    slots: 1,
    commands: [],
    builtin: 'e2e',
    description: 'Playwright, Cypress, and browser E2E suites',
  },
]

export const DEFAULT_CONFIG: QueueConfig = {
  profile: 'legacy',
  machineSlots: 1,
  workerBudget: 2,
  turboConcurrency: 2,
  hostScope: 'per-host',
  lanes: structuredClone(DEFAULT_LANES),
  lightCommands: [],
  queues: {
    tests: 2,
    e2e: 1,
    default: 1,
  },
  hostGroups: [],
  minFreeMb: 4096,
  stallMinutes: 5,
  timeoutMinutes: 0,
  autoRewriteClaude: false,
  brokerBind: '127.0.0.1',
  brokerPort: 0,
  sshHosts: [],
}

export function writeJsonAtomic(file: string, value: unknown, mode?: number): boolean {
  const dir = dirname(file)
  const temp = join(dir, `.${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`)
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, mode !== undefined ? { mode } : undefined)
    renameSync(temp, file)
    return true
  } catch {
    try {
      rmSync(temp, { force: true })
    } catch {
      /* ignore */
    }
    return false
  }
}

export function readJsonSafe<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

function positiveInt(v: unknown, fallback: number, min = 1, max = 64): number {
  const n = typeof v === 'number' ? v : Number.parseInt(String(v ?? ''), 10)
  return Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : fallback
}

function nonNegativeInt(v: unknown, fallback: number, max = 1_048_576): number {
  const n = typeof v === 'number' ? v : Number.parseInt(String(v ?? ''), 10)
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.floor(n) : fallback
}

function normalizeSlotMap(raw: unknown): Record<string, number> {
  const slots: Record<string, number> = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (/^[A-Za-z0-9_-]+$/.test(k)) {
        const parsed = positiveInt(v, 0, 1, 64)
        if (parsed > 0) slots[k] = parsed
      }
    }
  }
  return slots
}

function normalizeCommandList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = item.trim().replace(/\s+/g, ' ')
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

function normalizeLane(raw: unknown): QueueLane | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' && /^[A-Za-z0-9_-]+$/.test(r.id.trim()) ? r.id.trim() : null
  if (!id) return null
  const builtin = r.builtin === 'tests' || r.builtin === 'e2e' ? r.builtin : id === 'tests' || id === 'e2e' ? id : undefined
  const description = typeof r.description === 'string' && r.description.trim() ? r.description.trim() : undefined
  return {
    id,
    slots: positiveInt(r.slots, id === 'tests' ? 2 : 1, 1, 64),
    commands: normalizeCommandList(r.commands),
    ...(builtin ? { builtin } : {}),
    ...(description ? { description } : {}),
  }
}

function normalizeHostGroup(raw: unknown): HostGroupConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' && /^[A-Za-z0-9_-]+$/.test(r.id.trim()) ? r.id.trim() : null
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : id
  if (!id || !name) return null
  const hostIds = Array.isArray(r.hostIds)
    ? [...new Set(r.hostIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()))]
    : []
  const slots = normalizeSlotMap(r.slots)
  return {
    id,
    name,
    hostIds,
    ...(Object.keys(slots).length > 0 ? { slots } : {}),
  }
}

function normalizeSshHost(raw: unknown): SshHostConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : null
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : id
  const sshTarget = typeof r.sshTarget === 'string' ? r.sshTarget.trim() : ''
  if (!id || !name) return null
  const slots = normalizeSlotMap(r.slots)
  const platform =
    r.platform === 'linux' || r.platform === 'darwin' || r.platform === 'win32' || r.platform === 'unknown'
      ? r.platform
      : undefined
  const remoteHome = typeof r.remoteHome === 'string' && r.remoteHome.trim() ? r.remoteHome.trim() : undefined
  const remoteSetupAt = typeof r.remoteSetupAt === 'number' && Number.isFinite(r.remoteSetupAt) ? r.remoteSetupAt : undefined
  const installedHooks = Array.isArray(r.installedHooks)
    ? [
        ...new Set(
          r.installedHooks.filter(
            (x): x is 'claude' | 'codex' | 'antigravity' => x === 'claude' || x === 'codex' || x === 'antigravity',
          ),
        ),
      ]
    : undefined
  const connectionMode =
    r.connectionMode === 'direct' || r.connectionMode === 'tunnel' || r.connectionMode === 'auto'
      ? r.connectionMode
      : undefined
  const directUrl =
    typeof r.directUrl === 'string' && /^https?:\/\/.+/.test(r.directUrl.trim()) ? r.directUrl.trim() : undefined
  const rawPort = typeof r.remotePort === 'number' ? r.remotePort : Number.parseInt(String(r.remotePort ?? ''), 10)
  const remotePort =
    rawPort === 0 ? 0 : Number.isFinite(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? Math.floor(rawPort) : 0
  return {
    id,
    name,
    sshTarget,
    remotePort,
    enabled: r.enabled !== false,
    ...(connectionMode ? { connectionMode } : {}),
    ...(directUrl ? { directUrl } : {}),
    ...(Object.keys(slots).length > 0 ? { slots } : {}),
    ...(platform ? { platform } : {}),
    ...(remoteHome ? { remoteHome } : {}),
    ...(remoteSetupAt ? { remoteSetupAt } : {}),
    ...(installedHooks && installedHooks.length > 0 ? { installedHooks } : {}),
  }
}

export function normalizeConfig(raw: unknown): QueueConfig {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const hostScope: HostScope =
    obj.hostScope === 'shared' ? 'shared' : obj.hostScope === 'grouped' ? 'grouped' : 'per-host'

  // Build lanes from `lanes` array if present, else seed from defaults + legacy `queues` map
  const legacyQueues = normalizeSlotMap(obj.queues)
  const laneMap = new Map<string, QueueLane>()
  if (Array.isArray(obj.lanes) && obj.lanes.length > 0) {
    for (const item of obj.lanes) {
      const lane = normalizeLane(item)
      if (lane) laneMap.set(lane.id, lane)
    }
  } else {
    for (const def of DEFAULT_LANES) {
      laneMap.set(def.id, { ...structuredClone(def), slots: legacyQueues[def.id] ?? def.slots })
    }
    for (const [id, slots] of Object.entries(legacyQueues)) {
      if (id === 'default' || laneMap.has(id)) continue
      laneMap.set(id, { id, slots, commands: [] })
    }
  }
  // Ensure `queues` reflects every lane's slot count + `default`
  const lanes = [...laneMap.values()]
  const queues: Record<string, number> = { default: legacyQueues.default ?? 1 }
  for (const lane of lanes) queues[lane.id] = lane.slots

  // Deduplicate host group memberships so a host belongs to at most one group (first group wins)
  const claimedHosts = new Set<string>()
  const hostGroups: HostGroupConfig[] = []
  if (Array.isArray(obj.hostGroups)) {
    const seenGroupIds = new Set<string>()
    for (const item of obj.hostGroups) {
      const g = normalizeHostGroup(item)
      if (!g || seenGroupIds.has(g.id)) continue
      seenGroupIds.add(g.id)
      const uniqueMembers = g.hostIds.filter((hid) => {
        if (claimedHosts.has(hid)) return false
        claimedHosts.add(hid)
        return true
      })
      hostGroups.push({ ...g, hostIds: uniqueMembers })
    }
  }

  const sshHosts: SshHostConfig[] = Array.isArray(obj.sshHosts)
    ? obj.sshHosts.map(normalizeSshHost).filter((x): x is SshHostConfig => x !== null)
    : []
  const ignoredSshHostIds = Array.isArray(obj.ignoredSshHostIds)
    ? [...new Set(obj.ignoredSshHostIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()))]
    : []
  const brokerBind =
    typeof obj.brokerBind === 'string' && obj.brokerBind.trim() && !/\s/.test(obj.brokerBind.trim())
      ? obj.brokerBind.trim()
      : DEFAULT_CONFIG.brokerBind

  return {
    profile: obj.profile === 'claude-macos' ? 'claude-macos' : 'legacy',
    machineSlots: positiveInt(obj.machineSlots, 1),
    workerBudget: positiveInt(obj.workerBudget, 2),
    turboConcurrency: positiveInt(obj.turboConcurrency, 2),
    hostScope,
    lanes,
    lightCommands: normalizeCommandList(obj.lightCommands),
    queues,
    hostGroups,
    minFreeMb: nonNegativeInt(obj.minFreeMb, DEFAULT_CONFIG.minFreeMb, 1_048_576),
    stallMinutes: nonNegativeInt(obj.stallMinutes, DEFAULT_CONFIG.stallMinutes, 1440),
    timeoutMinutes: nonNegativeInt(obj.timeoutMinutes, DEFAULT_CONFIG.timeoutMinutes, 1440),
    autoRewriteClaude: obj.autoRewriteClaude === true,
    brokerBind,
    brokerPort: nonNegativeInt(obj.brokerPort, DEFAULT_CONFIG.brokerPort, 65535),
    sshHosts,
    ...(ignoredSshHostIds.length > 0 ? { ignoredSshHostIds } : {}),
  }
}

export function readConfig(file: string): QueueConfig {
  return normalizeConfig(readJsonSafe(file))
}

/** An installed machine profile takes precedence over legacy/project path overrides. */
export function readActiveConfig(env: NodeJS.ProcessEnv = process.env): QueueConfig {
  const canonical = join(resolveHome(env), '.agents', 'command-queue', 'config.json')
  if (existsSync(canonical)) {
    // Invalid canonical state must never turn a machine profile into a legacy bypass.
    const raw: unknown = JSON.parse(readFileSync(canonical, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid canonical command-queue configuration')
    const config = normalizeConfig(raw)
    if (config.profile === 'claude-macos') return config
  }
  return readConfig(resolvePaths(env).config)
}

export function writeConfig(file: string, config: QueueConfig): QueueConfig {
  const normalized = normalizeConfig(config)
  if (!writeJsonAtomic(file, normalized)) throw new Error(`Cannot save command-queue configuration: ${file}`)
  return normalized
}

/** Finds the HostGroup that contains `hostId`, or null when unassigned. */
export function findHostGroup(config: QueueConfig, hostId: string): HostGroupConfig | null {
  return config.hostGroups.find((g) => g.hostIds.includes(hostId)) ?? null
}

/** Resolves which queue pool (`all`, `group:<id>`, or `<hostId>`) owns `hostId` under the current `hostScope`. */
export function resolveHostPool(
  config: QueueConfig,
  hostId: string,
  hostName: string,
): {
  poolKind: 'all' | 'group' | 'host'
  poolId: string
  poolName: string
  slotOverrides?: Record<string, number>
} {
  if (config.hostScope === 'shared') {
    return { poolKind: 'all', poolId: 'all', poolName: 'all hosts' }
  }
  if (config.hostScope === 'grouped') {
    const group = findHostGroup(config, hostId)
    if (group) {
      return {
        poolKind: 'group',
        poolId: `group:${group.id}`,
        poolName: group.name,
        slotOverrides: group.slots,
      }
    }
  }
  const ssh = hostId !== 'local' ? config.sshHosts.find((h) => h.id === hostId) : undefined
  return {
    poolKind: 'host',
    poolId: hostId,
    poolName: ssh?.name ?? hostName,
    slotOverrides: ssh?.slots,
  }
}

/** Converts dynamic plugin lanes and `lightCommands` into classifier rules (longest word prefix wins). */
export function configToQueueRules(config: QueueConfig): ParsedQueueRules | null {
  const lightRules: RepoQueueRule[] = config.lightCommands.map((cmd) => ({
    words: cmd.trim().split(/\s+/),
    queue: null,
  }))
  const heavyRules: RepoQueueRule[] = config.lanes.flatMap((lane) =>
    lane.commands.map((cmd) => ({
      words: cmd.trim().split(/\s+/),
      queue: lane.id,
    })),
  )
  // Longer prefixes come first so e.g. `pnpm test:db` beats `pnpm test`
  lightRules.sort((a, b) => b.words.length - a.words.length)
  heavyRules.sort((a, b) => b.words.length - a.words.length)
  const rules = [...lightRules, ...heavyRules]
  return rules.length > 0 ? { rules } : null
}

export function envSlots(env: NodeJS.ProcessEnv, queue: string): number | null {
  const key = queue.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  const raw = env[`${SLOTS_ENV_PREFIX}${key}`]
  if (raw === undefined) return null
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function resolveMinFreeMb(config: QueueConfig, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[MIN_FREE_ENV]
  if (raw !== undefined) {
    const n = Number.parseInt(raw, 10)
    if (Number.isFinite(n) && n >= 0) return n
  }
  return config.minFreeMb
}

export function resolveSlots(opts: {
  flag?: string | number
  queue: string
  hostId?: string | null
  config: QueueConfig
  env?: NodeJS.ProcessEnv
}): { slots: number; source: 'config' | 'env' } {
  const flagNum = opts.flag !== undefined ? Number.parseInt(String(opts.flag), 10) : Number.NaN
  if (Number.isFinite(flagNum) && flagNum > 0) return { slots: flagNum, source: 'env' }
  const fromEnv = envSlots(opts.env ?? process.env, opts.queue)
  if (fromEnv !== null) return { slots: fromEnv, source: 'env' }

  if (opts.hostId) {
    const pool = resolveHostPool(opts.config, opts.hostId, opts.hostId)
    const override = pool.slotOverrides?.[opts.queue]
    if (override && override > 0) return { slots: override, source: 'config' }
  }

  const lane = opts.config.lanes.find((l) => l.id === opts.queue)
  if (lane) return { slots: lane.slots, source: 'config' }
  return { slots: opts.config.queues[opts.queue] ?? 1, source: 'config' }
}

/** Walks up from `cwd` to locate the nearest directory containing `.git`. */
export function repoTop(cwd: string | undefined): string | null {
  if (!cwd) return null
  let current = resolve(cwd)
  for (;;) {
    if (existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/**
 * Loads combined classification rules in priority order:
 *   1. Repo config (`.orca/command-queue.json`)
 *   2. Box config (`COMMAND_QUEUE_CONFIG`)
 *   3. Plugin dynamic lanes & `lightCommands` from `QueueConfig`
 */
export function loadEffectiveQueueRules(
  cwd: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  config?: QueueConfig,
  warn: (line: string) => void = () => {},
): ParsedQueueRules | null {
  const readRuleFile = (file: string, required: boolean): ParsedQueueRules | null => {
    if (!required && !existsSync(file)) return null
    try {
      return parseQueueConfig(readFileSync(file, 'utf8'))
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      warn(`command-queue: ignoring queue config ${file}: ${msg}\n`)
      return null
    }
  }
  const top = repoTop(cwd)
  const repoRules = top
    ? REPO_CONFIGS.map((rel) => readRuleFile(join(top, rel), false)).filter((x): x is ParsedQueueRules => x !== null)
    : []
  const boxPath = env[CONFIG_ENV]?.trim()
  const boxRules = boxPath ? readRuleFile(boxPath, true) : null
  const pluginRules = config ? configToQueueRules(config) : null
  return mergeQueueConfigs(...repoRules, boxRules, pluginRules)
}

export const loadRepoQueueRules = loadEffectiveQueueRules

/** Applies key=value CLI config mutations (`hostScope=grouped`, `queues.db=1`, `minFreeMb=2048`, etc.). */
export function applyConfigEntries(config: QueueConfig, entries: Record<string, string>): QueueConfig {
  const next: QueueConfig = structuredClone(config)
  for (const [key, raw] of Object.entries(entries)) {
    const val = raw.trim()
    if (key === 'profile') {
      if (val !== 'legacy' && val !== 'claude-macos') throw new Error('profile must be legacy or claude-macos')
      next.profile = val
    } else if (key === 'machineSlots' || key === 'workerBudget' || key === 'turboConcurrency') {
      const n = Number(val)
      if (!Number.isInteger(n) || n < 1 || n > 64) throw new Error(`${key} must be 1..64`)
      next[key] = n
    } else if (key === 'hostScope' || key === 'scope') {
      if (val !== 'per-host' && val !== 'grouped' && val !== 'shared') {
        throw new Error(`hostScope must be "per-host", "grouped", or "shared", got ${JSON.stringify(val)}`)
      }
      next.hostScope = val
    } else if (key === 'minFreeMb') {
      const n = Number.parseInt(val, 10)
      if (!Number.isFinite(n) || n < 0 || n > 1_048_576) throw new Error(`minFreeMb must be 0..1048576`)
      next.minFreeMb = n
    } else if (key === 'stallMinutes') {
      const n = Number.parseInt(val, 10)
      if (!Number.isFinite(n) || n < 0 || n > 1440) throw new Error(`stallMinutes must be 0..1440`)
      next.stallMinutes = n
    } else if (key === 'timeoutMinutes') {
      const n = Number.parseInt(val, 10)
      if (!Number.isFinite(n) || n < 0 || n > 1440) throw new Error(`timeoutMinutes must be 0..1440`)
      next.timeoutMinutes = n
    } else if (key === 'autoRewriteClaude') {
      if (val !== 'true' && val !== 'false') throw new Error(`autoRewriteClaude must be true or false`)
      next.autoRewriteClaude = val === 'true'
    } else if (key === 'brokerBind') {
      if (!val || /\s/.test(val)) throw new Error(`brokerBind must be a valid host/IP without spaces`)
      next.brokerBind = val
    } else if (key === 'brokerPort') {
      const n = Number.parseInt(val, 10)
      if (!Number.isFinite(n) || n < 0 || n > 65535) throw new Error(`brokerPort must be 0..65535`)
      next.brokerPort = n
    } else if (key.startsWith('queues.') || key.startsWith('lanes.')) {
      const q = key.slice(key.indexOf('.') + 1)
      if (!/^[A-Za-z0-9_-]+$/.test(q)) throw new Error(`invalid lane name ${JSON.stringify(q)}`)
      const n = Number.parseInt(val, 10)
      if (!Number.isFinite(n) || n < 1 || n > 64) throw new Error(`${key} must be 1..64`)
      const existing = next.lanes.find((l) => l.id === q)
      if (existing) existing.slots = n
      else next.lanes.push({ id: q, slots: n, commands: [] })
      next.queues[q] = n
    } else {
      throw new Error(`unknown config key ${JSON.stringify(key)}`)
    }
  }
  return normalizeConfig(next)
}
