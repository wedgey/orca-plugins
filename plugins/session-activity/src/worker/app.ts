import { existsSync } from 'node:fs'
import type { PluginRequests } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { isRunEvent, type ActivityEvent, type Epic, type Model, type ReadError, type Run, type RunActivityEvent, type StartError, type Step } from '../model/types'
import { registerStartEpic } from './start-epic'
import { appendActivity, diffActivity, type Snapshot } from './activity'
import { buildEpic, currentAsks, laneOf, questionOf, type StoredEpic, type Work } from './build'
import { CliError, type Cli } from './cli'
import { CONTRACT } from './contract-copy'
import { gitHub, listPrHeads, readPrs, type PrHead, type TaskManager, type TitledPr, type TrackerEpic, type TrackerIssue } from './github'
import { isJiraKey, jiraEpic, keepSubtasks, parseJiraUrl, prMatches, withPrs } from './jira'
import { notifier } from './notifications'
import { homesOf, owned, resolved, type Focus, type Home, type Tree } from './focus'
import { links as linksAny, locate, within, orca as orcaCli, readAgents, readLinks, readRun, readRuns, readTasks, readTerminalList, selectorOf, type Location, type OrcaDispatch, type OrcaRunState, type OrcaWorker, type WorktreeLinks } from './orca'
import { ASK_STEPS, buildRun, diffRuns, runOfObjective, runPromptFor, stepsOf, withStepStarts, type RunSnapshot, type StoredRun } from './runs'
import { familyOf, prNow, readSpaces, spaceKey, ticketFor, topAgent, workspaceOf, type Space } from './spaces'
import { statusBar } from './status-bar'

export const POLL_MS = 30_000
export const GITHUB_MS = 30_000
export const MAX_POLL_MS = 480_000
/** One runtime's whole read; an offline environment must not hold up the others for the CLI's 30 s timeout. */
const READ_MS = 15_000
/** A link waits this long for Orca's browser, then the system browser is offered. */
const LINK_MS = 15_000
/** A Jira read through an environment, its subtasks' (SUBTASKS_MS) included: the owner's take longer than READ_MS. */
const JIRA_MS = 40_000
/** A runtime that times out or cannot be reached is skipped this long, doubled per failure up to the max, so it never holds up a refresh. */
export const BACKOFF_MS = 60_000
export const MAX_BACKOFF_MS = 300_000
/** How long, from when its reads start, a refresh waits for reads through saved environments; a later answer is kept for the refresh it starts. */
export const SOFT_MS = 5_000
const UNREACHABLE = /timed out|could not connect/i
/** Orca's own word that it cannot reach a runtime; a read that only ran long says nothing about the host. */
const CANNOT_CONNECT = /could not connect/i
/** How often every saved environment is asked whether it holds a new link or run; a refresh reads only the ones that hold something. */
export const SWEEP_MS = 5 * 60_000
/** How often a linked issue that is not an epic is asked again, in case it gains sub-issues. */
const LINK_RECHECK_MS = 5 * 60_000
const PROBE_MS = 5_000
/** A refresh slower than this logs each phase's time, which `orca plugin logs` shows. */
const SLOW_TICK_MS = 5_000
export const DEFAULT_CAP = 3
const MAX_SESSIONS = 100
/** How long a start without a run yet counts as running, so a second press does not launch twice. */
const START_GRACE_MS = 10 * 60_000

/** GitHub's next delay: back to the base after a clean round, doubled up to the cap after a rate limit. */
export const nextDelay = (current: number, rateLimited: boolean): number => (rateLimited ? Math.min(current * 2, MAX_POLL_MS) : GITHUB_MS)

/** A runtime's next back-off after a failed read: none for an error that is not about reaching it, else doubled from the last one. */
export const nextBackoff = (error: string, current: number | undefined): number | null =>
  UNREACHABLE.test(error) ? (current ? Math.min(current * 2, MAX_BACKOFF_MS) : BACKOFF_MS) : null

/** The orchestrator's first prompt: the skill to load, the contract, the epic, the lane cap, the person's notes. */
export const promptFor = (url: string, { skill, cap, notes }: { skill: string | null; cap: number; notes?: string }): string =>
  [skill && `Load skill ${skill} first.`, CONTRACT.trim(), `Epic: ${url}`, `Lane cap: ${cap}`, notes?.trim() && `Notes:\n${notes.trim()}`]
    .filter(Boolean)
    .join('\n\n')

type Out<K extends keyof PluginRequests> = Promise<PluginRequests[K]['output']>
type Session = { sessionId: string; workspaceId: string | null }
/** `isHere` says whether a folder is on this computer; tests fake it. */
type Deps = { cli: Cli; now: () => number; tm?: TaskManager; isHere?: (path: string) => boolean; slowTickMs?: number; softMs?: number }

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const delay = (ms: number) => new Promise<void>((r) => (setTimeout(r, ms) as { unref?: () => void }).unref?.())
/** Whether `p` settles within `ms`; it never rejects. */
const settles = (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true, () => true), delay(ms).then(() => false)])
/** A read that may outlive the refresh that started it; `result` once it settles. */
type Pending<T> = { done: boolean; result?: PromiseSettledResult<T> }

/** One runtime's runs by epic, issue or task id, and the lane ties they were matched with. */
type RunsRead = { states: Map<string, OrcaRunState>; ties: [string, string][] }

/** One refresh's tracker reads by environment and target, so the steps that need the same answer share one read. */
type Reads = { jira: Map<string, Promise<TrackerEpic | null>>; heads: Map<string, Promise<PrHead[]>>; prs: Map<string, Promise<TitledPr[]>> }
const newReads = (): Reads => ({ jira: new Map(), heads: new Map(), prs: new Map() })
/** Starts a read once per key; the catch where it starts keeps a read that nothing ends up awaiting from rejecting unhandled. */
function shared<T>(m: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
  let p = m.get(key)
  if (!p) {
    p = read()
    p.catch(() => {})
    m.set(key, p)
  }
  return p
}

export function start(orca: OrcaWorkerApi, { cli, now, tm = gitHub(cli), isHere = existsSync, slowTickMs = SLOW_TICK_MS, softMs = SOFT_MS }: Deps): { stop(): void } {
  const iso = () => new Date(now()).toISOString()
  let stored: Record<string, StoredEpic> = {}
  let storedRuns: Record<string, StoredRun> = {}
  /** Task starts whose session has not made its run yet: a task has no id until then. */
  let pendingTasks: { text: string; at: string; workspace?: string }[] = []
  let activity: (ActivityEvent | RunActivityEvent)[] = []
  let snapshot: Snapshot = {}
  let runSnapshot: RunSnapshot = {}
  let sessions: Record<string, Session> = {}
  /** Every Orca run the panel shows, epics' and issue or task runs' (`kind` set), by id. */
  const runs = new Map<string, OrcaRunState>()
  /** By runtime, then terminal: the to-do list of each open session whose run names no epic, issue or task. Kept while a runtime is down. */
  const todos = new Map<string | null, Map<string, Step[]>>()
  const issues = new Map<string, { issue: TrackerIssue; at: string }>()
  /** Each runtime's read error; null keys this computer's Orca. */
  const orcaErrors = new Map<string | null, ReadError>()
  const trackers = new Map<string, { epic: TrackerEpic; at: string }>()
  const ghErrors = new Map<string, ReadError>()
  /** Epics a live worktree links, by id, with the environment whose Orca holds that worktree. */
  let linked = new Map<string, string | null>()
  /** Whether a linked issue is an epic, and when a "no" or a failed check may ask GitHub again. */
  const linkCheck = new Map<string, { epic: boolean; next: number; error?: string }>()
  /** Each runtime's worktrees from its last list, kept while it is down. */
  const trees = new Map<string | null, Tree[]>()
  /** Each shown epic's and run's terminals last seen open, kept in storage so a run whose sessions closed still belongs to its workspace after a reload. */
  let homes: Record<string, Home[]> = {}
  /** Each runtime's workspaces with their agents and PRs, kept while it is down. */
  const spaces = new Map<string | null, Space[]>()
  const spaceReads = new Map<string | null, Promise<void>>()
  /** The runtimes whose runs were read at least once. */
  const runsRead = new Set<string | null>()
  /** The environments whose last run read is still out. */
  const runsLate = new Set<string>()
  /** The epic each `lineage` key tied when the runs now shown were read: one they left without a run has none. */
  const tiesRead = new Map<string, string>()
  /** When each runtime last listed its workspaces (ms). */
  const spaceAt = new Map<string | null, number>()
  const spaceErrors = new Map<string | null, string>()
  /** The ticket each workspace works, by `spaceKey`, from the last refresh. */
  /** Every ticket each workspace works: one in each epic that holds it. */
  let ticketAt = new Map<string, { epic: string; ticket: string }[]>()
  const repoAt = new Map<string, string>()
  /** A Jira epic's link and the repos of the worktrees that link it, whose PRs may name its tickets. */
  const jiraUrls = new Map<string, string>()
  const jiraRepos = new Map<string, Set<string>>()
  const linkErrors = new Map<string | null, string>()
  let ghDelay = GITHUB_MS
  let ghNext = 0
  const dispatchCache = new Map<string, OrcaDispatch>()
  const located = new Map<string, Location>()
  /** Every saved environment that held a workspace; kept across reloads so a failed read never stops its poll. */
  let environments: string[] = []
  /** When a lookup that no Orca answered may run again, so a poll does not probe on every tick. */
  const lostUntil = new Map<string, number>()
  /**
   * A saved environment's back-off, fed by every read through it: skipped until `until`, keeping its last data and error. Once that passes,
   * its lists are asked again without holding up a refresh, and its tracker reads and link checks wait until one answers and clears it.
   */
  const backoff = new Map<string, { until: number; ms: number }>()
  const down = (env: string | null | undefined) => !!env && now() < (backoff.get(env)?.until ?? 0)
  const suspect = (env: string | null | undefined) => !!env && backoff.has(env)
  /** Starts or doubles a back-off when a runtime cannot be reached, logging it once; true when it is in one. Reads that fail together count once. */
  const failed = (env: string | null, e: unknown, what: string): boolean => {
    if (!env) return false
    if (down(env)) return true
    const ms = nextBackoff(message(e), backoff.get(env)?.ms)
    if (!ms) return false
    backoff.set(env, { until: now() + ms, ms })
    orca.log(`${what} (${env}): ${message(e)}; skipped for ${ms / 1000} s`)
    return true
  }
  /** When this refresh stops waiting for environments, on the wall clock: every wait through one shares it. */
  let budgetEnd = 0
  const budget = () => Math.max(0, budgetEnd - Date.now())
  /** Each environment's list read still out after its refresh stopped waiting. */
  const pendingRuns = new Map<string, Pending<RunsRead>>()
  const pendingLinks = new Map<string, Pending<WorktreeLinks[]>>()
  /**
   * An environment's read, waited for until the refresh's budget runs out, or not at all while its back-off is on record. One that misses the wait stays out, one per
   * environment: an answer is kept for the refresh it starts, a failure goes to `lost` at once. Undefined while it is out.
   */
  async function envRead<T>(m: Map<string, Pending<T>>, env: string, read: () => Promise<T>, lost: (e: unknown) => void): Promise<PromiseSettledResult<T> | undefined> {
    let entry = m.get(env)
    if (!entry) {
      const mine: Pending<T> = { done: false }
      entry = mine
      m.set(env, mine)
      const settled = read().then(
        (value) => ((mine.done = true), (mine.result = { status: 'fulfilled', value })),
        (reason: unknown) => ((mine.done = true), (mine.result = { status: 'rejected', reason }))
      )
      const wait = suspect(env) ? 0 : budget()
      if (wait) await settles(settled, wait)
      if (!mine.done)
        void settled.then((r) => {
          // A newer read for this host replaced it: its answer is older than what is shown.
          if (m.get(env) !== mine) return
          if (r.status === 'fulfilled') return void (!stopped && refresh())
          // Dropped, or a refresh after the back-off would take this old failure instead of asking the host again.
          m.delete(env)
          lost(r.reason)
        })
    }
    if (!entry.done) return undefined
    m.delete(env)
    return entry.result
  }
  /** An answer parked before a back-off is not taken after it as news of the host. */
  const dropDone = (m: Map<string, Pending<unknown>>, env: string | null) => {
    if (env && m.get(env)?.done) m.delete(env)
  }
  /** Link checks still out, by link id, so a refresh never starts a second one. */
  const checking = new Map<string, Promise<void>>()
  /** Repo lookups by `env|path` still out; one through an environment that misses the budget is learnt by a later refresh. */
  const repoReads = new Map<string, Promise<string | null>>()
  async function repoRead(env: string | null, key: string, path: string): Promise<string | null> {
    let asked = repoReads.get(key)
    const out = !!asked
    if (!asked) {
      asked = viaEnv(env, tmFor(env).repoOf(path))
        .then((repo) => (repo && repoAt.set(key, repo), repo), () => null)
        .finally(() => repoReads.delete(key))
      repoReads.set(key, asked)
    }
    if (!env || (await settles(asked, out ? 0 : budget()))) return asked
    void asked.then((repo) => void (repo && !stopped && refresh()))
    return null
  }
  /** Epic and issue reads through an environment still out, by `ghKey`. */
  const trackerReads = new Map<string, Promise<void>>()
  /** The focused workspace's environment, null for this computer's; read at once, like the ones that hold an epic or run. */
  let focusEnv: string | null = null
  /** Environments a sweep found holding a link or run; read by the next refresh, which then tracks what they hold. */
  const discovered = new Set<string>()
  /** Environments whose last worktree list linked an epic, or a link not yet known to be a plain issue. */
  const linking = new Set<string>()
  const mayBeEpic = (id: string) => {
    const c = linkCheck.get(id)
    return !c || c.epic || !!c.error
  }
  /** A worktree's links that may be epics: its Jira keys, and its GitHub issues once its repo is known. */
  const linkIds = (l: { jira: { key: string }[]; issues: number[] }, repo: string | null | undefined) => [
    ...l.jira.map((j) => j.key),
    ...(repo ? l.issues.map((n) => tm.parse(`${repo}#${n}`)?.id).filter((id): id is string => !!id) : [])
  ]
  let sweepNext = 0
  /** The saved environments a normal refresh reads: those holding a shown epic, run or link, the focused one, and the sweep's finds. */
  const tracked = (): string[] => {
    const held = new Set<string | null | undefined>([focusEnv, ...discovered, ...linking, ...linked.values(), ...[...runs.values()].map((s) => s.environment)])
    for (const v of [...Object.values(stored), ...Object.values(storedRuns)]) held.add(v.environment)
    return environments.filter((e) => held.has(e))
  }
  /** `env|runId` to the epic whose linking worktree (`path`) the run's lane worktrees were made from. Kept while a runtime is down or that worktree still may link an epic. */
  const lineage = new Map<string, { epic: string; path: string }>()
  /** Any orca read through an environment that Orca says cannot connect puts it in back-off; a slow Jira or gh read does not. */
  const cliFor = (environment: string | null | undefined): Cli =>
    environment
      ? (tool, args, options) =>
          tool === 'orca'
            ? cli(tool, [...args, '--environment', environment], options).catch((e: unknown) => {
                if (CANNOT_CONNECT.test(message(e))) failed(environment, e, `orca ${args.slice(0, 2).join(' ')}`)
                throw e
              })
            : cli(tool, args, { ...options, environment })
      : cli
  const tmFor = (environment: string | null | undefined): TaskManager => (environment ? gitHub(cliFor(environment)) : tm)
  const viaEnv = <T>(env: string | null, p: Promise<T>) => (env ? within(READ_MS, p) : p)
  const jiraOf = (reads: Reads, env: string | null, id: string) =>
    shared(reads.jira, `${env}|${id}`, () => (env ? within(JIRA_MS, jiraEpic(cliFor(env), id)) : jiraEpic(cli, id)))
  const headsOf = (reads: Reads, env: string | null, repo: string) => shared(reads.heads, `${env}|${repo}`, () => viaEnv(env, listPrHeads(cliFor(env), repo)))
  /** Keyed by the PR numbers: a read started for the last refresh's matches serves this one only while they stay the same. */
  const prsOf = (reads: Reads, env: string | null, repo: string, heads: PrHead[]) =>
    shared(reads.prs, `${env}|${repo}|${heads.map((h) => h.number).sort((a, b) => a - b)}`, () => viaEnv(env, readPrs(cliFor(env), repo, heads)))
  /** Each Jira epic's last matched PRs per environment and repo, which the next refresh reads early. */
  const prsSeen = new Map<string, { env: string | null; repo: string; heads: PrHead[] }[]>()
  /** Every shown epic and run, whichever workspace they belong to: the status bar, notifications and starts read it. */
  let all: Model = { epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: DEFAULT_CAP }, activity: [] }
  /** What the panel gets: only the focused workspace's work. */
  let model: Model = all
  /** The focused workspace; null when none is. */
  let focus: Focus | null = null
  /** Whether a refresh has read the focus yet, and whether one has built `all`: before that the panel keeps its loading state. */
  let focusRead = false
  let hasAll = false
  /** Rises with each switch, so a refresh's read that started before one does not undo it. */
  let focusSeq = 0
  /** Each workspace's last read focus, so a switch back to one is matched by folder at once. */
  const focusSeen = new Map<string, Focus>()
  let posted = ''
  let stopped = false
  const showStatusBar = statusBar(orca)
  const notify = notifier(orca)
  let timer: ReturnType<typeof setTimeout> | undefined

  const load = async <T>(key: string, fallback: T): Promise<T> => {
    try {
      return ((await orca.storage.get(key)) as T | null) ?? fallback
    } catch (e) {
      orca.log(`storage ${key}: ${message(e)}`)
      return fallback
    }
  }
  const save = async (key: string, value: unknown) => {
    try {
      await orca.storage.set(key, value as never)
    } catch (e) {
      orca.log(`storage ${key}: ${message(e)}`)
    }
  }
  const setting = async (key: string): Promise<unknown> => {
    try {
      return (await orca.settings.get(key)) ?? null
    } catch {
      return null
    }
  }
  /** Unset means the plugin's own run-epic skill; only an explicit empty value loads none. */
  const orchestratorSkill = async () => {
    const v = await setting('orchestratorSkill')
    return v === null ? 'run-epic' : String(v) || null
  }
  const laneCap = async () => Number(await setting('laneCap')) || DEFAULT_CAP
  const loaded = (async () => {
    stored = await load('epics', stored)
    storedRuns = await load('runs', storedRuns)
    pendingTasks = await load('pendingTasks', pendingTasks)
    activity = await load('activity', activity)
    snapshot = await load('snapshot', snapshot)
    runSnapshot = await load('runSnapshot', runSnapshot)
    sessions = await load('sessions', sessions)
    environments = await load('environments', environments)
    homes = await load('homes', homes)
  })()

  const storeOf = (kind: OrcaRunState['kind']): Record<string, StoredEpic | StoredRun> => (kind ? storedRuns : stored)
  const removedBefore = (id: string, state: OrcaRunState | { run: { createdAt: string }; kind?: OrcaRunState['kind'] }) => {
    const removed = storeOf(state.kind)[id]?.removed
    return !!removed && state.run.createdAt <= removed
  }
  const visibleIn = (store: () => Record<string, StoredEpic | StoredRun>) => (id: string) => {
    const { removed, startedAt } = store()[id] ?? {}
    // epic.remove drops startedAt, so a startedAt beside removed is a start made after it.
    return !removed || !!startedAt || (runs.get(id)?.run.createdAt ?? '') > removed
  }
  const visible = visibleIn(() => stored)
  const visibleRun = visibleIn(() => storedRuns)

  /** `ok` gets `runs|env` for each runtime whose run list was read. */
  async function readOrca(envs: string[], ok: Set<string>) {
    try {
      const runtimes = [null, ...envs]
      const read = await Promise.all(
        runtimes.map(async (env) => {
          if (down(env)) return dropDone(pendingRuns, env), { env, skip: true as const }
          // A sweep's lists are newer than a read still out: the read below starts from them.
          if (env && sweptRuns.has(env)) pendingRuns.delete(env)
          if (!env) return readRuntime(env).then((read) => ({ env, ...read }), (e: unknown) => ({ env, error: e }))
          const r = await envRead(pendingRuns, env, () => within(READ_MS, readRuntime(env)), (e) => lostRuns(env, e))
          return !r ? { env, skip: true as const } : r.status === 'fulfilled' ? { env, ...r.value } : { env, error: r.reason }
        })
      )
      const newest = new Map<string, OrcaRunState>()
      const keep = (id: string, state: OrcaRunState) => {
        if (!newest.has(id) || newest.get(id)!.run.createdAt < state.run.createdAt) newest.set(id, state)
      }
      for (const r of read) {
        if ('states' in r) {
          for (const [id, state] of r.states) keep(id, state)
          orcaErrors.delete(r.env)
          runsRead.add(r.env)
          // Here, not when the read ends: an answer still parked has not reached `runs`.
          for (const [key, epic] of r.ties) tiesRead.set(key, epic)
          if (r.env) runsLate.delete(r.env)
          if (r.env) backoff.delete(r.env)
          ok.add(`runs|${r.env}`)
        } else {
          // A runtime that fails keeps its last runs, so its epics do not lose their lanes while it is down.
          for (const [id, state] of runs) if ((state.environment ?? null) === r.env) keep(id, state)
          if ('error' in r) lostRuns(r.env, r.error)
          else if (r.env) runsLate.add(r.env)
        }
      }
      // A runtime this refresh does not read keeps its runs.
      for (const [id, state] of runs) if (!runtimes.includes(state.environment ?? null)) keep(id, state)
      runs.clear()
      for (const [id, state] of newest) if (!removedBefore(id, state)) runs.set(id, state)
    } catch (e) {
      orcaErrors.set(null, { source: 'orca', message: message(e) })
    }
  }

  const lostLinks = (env: string | null, e: unknown) => {
    if (!failed(env, e, 'worktree list') && linkErrors.get(env) !== message(e)) orca.log(`worktree list${env ? ` (${env})` : ''}: ${message(e)}`)
    linkErrors.set(env, message(e))
  }
  const lostRuns = (env: string | null, e: unknown) => {
    orcaErrors.set(env, { source: 'orca', message: message(e) })
    failed(env, e, 'run list')
  }

  /** One Orca runtime's runs, each epic's, issue's and task's newest, tagged with the runtime. */
  async function readRuntime(environment: string | null): Promise<RunsRead> {
    const c = cliFor(environment)
    // The last refresh's runs here are read beside the run list; one that is no longer its id's newest run is read again below.
    const last = [...runs.values()].filter((s) => (s.environment ?? null) === environment)
    const early = new Map<string, Promise<OrcaRunState>>()
    for (const s of last) shared(early, s.run.id, () => readRun(c, s.run, {}, dispatchCache))
    const earlyAgents = last.length ? readAgents(c) : null
    earlyAgents?.catch(() => {})
    const [all, { last: terminals, panes }] = await (take(sweptRuns, environment) ?? Promise.all([readRuns(c), readTerminalList(c)]))
    const newest = new Map<string, { run: (typeof all)[number]; kind?: 'issue' | 'task' }>()
    /** The newest run of each open session that names nothing the panel shows. */
    const plain = new Map<string, (typeof all)[number]>()
    for (const r of all) {
      const named = runOfObjective(r.objective, r.id, tm.parse)
      // An objective that names no epic may still be one by its lanes' worktrees.
      const id = named ? named.id : (idOf(r) ?? lineage.get(`${environment}|${r.id}`)?.epic)
      if (id && (!newest.has(id) || newest.get(id)!.run.createdAt < r.createdAt)) newest.set(id, { run: r, kind: named?.kind })
      if (!named && !id && r.coordinator && r.coordinator in terminals && (plain.get(r.coordinator)?.createdAt ?? '') < r.createdAt) plain.set(r.coordinator, r)
    }
    const ties = [...lineage].filter(([key]) => key.startsWith(`${environment}|`)).map(([key, l]): [string, string] => [key, l.epic])
    for (const [id, n] of newest) if (removedBefore(id, n)) newest.delete(id)
    // Beside the run reads, not before them: awaiting it first adds a round trip to every refresh.
    const agentsRead = newest.size ? (earlyAgents ?? readAgents(c)).catch((e) => (orca.log(`agent list: ${message(e)}`), {})) : {}
    void readTodos(environment, plain)
    const [agents, reads] = await Promise.all([agentsRead, Promise.all([...newest].map(([, { run }]) => early.get(run.id) ?? readRun(c, run, terminals, dispatchCache)))])
    // An early read holds the last list's run and no terminals; this refresh's replace them.
    return { ties, states: new Map([...newest].map(([id, { run, kind }], i) => [id, { ...reads[i], run, terminals, environment, agents, panes, ...(kind && { kind }) }] as const)) }
  }

  const todoReads = new Set<string | null>()
  /** Reads the lists of these sessions, by terminal, and posts them. Never awaited: a slow list must not make the run read beside it late. */
  async function readTodos(env: string | null, sessions: ReadonlyMap<string, { id: string }>) {
    if (todoReads.has(env)) return
    todoReads.add(env)
    const before = todos.get(env)
    const lists = await Promise.all(
      [...sessions].map(async ([handle, r]) => [handle, await viaEnv(env, readTasks(cliFor(env), r.id)).then(stepsOf, () => before?.get(handle) ?? [])] as const)
    )
    todoReads.delete(env)
    todos.set(env, new Map(lists.filter(([, steps]) => steps.length)))
    if (!stopped) publish()
  }

  /** The epic, issue or task a run's objective names; the run prefix comes first, as a task's text can hold an issue link that the epic parse would take. */
  const idOf = (r: { id: string; objective: string }): string | null | undefined => {
    const named = runOfObjective(r.objective, r.id, tm.parse)
    const words = r.objective.split(/\s+/)
    return named ? named.id : (words.map((w) => tm.parse(w)?.id).find(Boolean) ?? words.map(jiraLink).find(Boolean))
  }

  /** A find's lists, read by the refresh it starts instead of asking the host again. */
  const sweptLinks = new Map<string, Awaited<ReturnType<typeof readLinks>>>()
  const sweptRuns = new Map<string, Promise<[Awaited<ReturnType<typeof readRuns>>, Awaited<ReturnType<typeof readTerminalList>>]>>()
  const take = <T>(m: Map<string, T>, env: string | null) => {
    const v = env ? m.get(env) : undefined
    if (env) m.delete(env)
    return v
  }
  let sweeping: Promise<void> | null = null
  const sweep = () => (sweeping ??= sweepAll().finally(() => (sweeping = null)))
  /** Asks each saved environment that no refresh reads whether it holds a link or a run; a find is read by a refresh at once. Never awaited by a refresh. */
  async function sweepAll() {
    sweepNext = now() + SWEEP_MS
    const known = new Set(tracked())
    await Promise.all(
      environments
        .filter((env) => !known.has(env))
        .map(async (env) => {
          const c = cliFor(env)
          const answered = new Set<string>()
          const read = <T>(what: 'runs' | 'worktrees', p: () => Promise<T[]>): Promise<T[]> =>
            down(env)
              ? Promise.resolve([])
              : within(READ_MS, p()).then(
                  (x) => (backoff.delete(env), answered.add(what), x),
                  (e: unknown) => (failed(env, e, what === 'runs' ? 'run list' : 'worktree list'), [])
                )
          // Beside the run list, so the refresh a find starts has all its first reads.
          const terminals = down(env) ? null : within(READ_MS, readTerminalList(c))
          terminals?.catch(() => {})
          const [links, all] = await Promise.all([read('worktrees', () => readLinks(c)), read('runs', () => readRuns(c))])
          // A worktree that links a known plain issue holds nothing to show, or the host would be read on every refresh.
          // A GitHub link whose repo is not known yet may be an epic too; the refresh learns its repo.
          const holds = all.some((r) => idOf(r)) || links.some((l) => {
            const repo = repoAt.get(`${env}|${l.path}`) ?? (l.projectId && tm.repoOfProject(l.projectId))
            return linkIds(l, repo).some(mayBeEpic) || (!repo && l.issues.length > 0)
          })
          // Each find is read at once, so a host that never answers does not hold up the others.
          if (holds && !stopped) {
            if (answered.has('worktrees')) sweptLinks.set(env, links)
            if (answered.has('runs') && terminals) {
              const both = terminals.then((t) => [all, t] as [typeof all, typeof t])
              // Parked until a refresh takes it; a failure is that refresh's to report.
              both.catch(() => {})
              sweptRuns.set(env, both)
            }
            discovered.add(env)
            void refresh()
          }
        })
    )
  }

  const jiraLink = (word: string) => {
    const j = parseJiraUrl(word)
    if (j) jiraUrls.set(j.id, j.url)
    return j?.id
  }

  /** Every epic that a live worktree on any runtime links, and the runs its lane worktrees were made by; true when a run was newly tied to or untied from an epic. `ok` gets `worktrees|env` for each runtime whose worktree list was read. */
  async function readLinked(force: boolean, reads: Reads, envs: string[], ok: Set<string>): Promise<boolean> {
    let tied = false
    // The check shares the GitHub back-off, so a rate limit stops it too; a never-checked link on a host the sweep just found skips only the normal wait, never a rate-limit back-off.
    const due = (id: string, env: string | null) => {
      const c = linkCheck.get(id)
      return !c?.epic && (force || (!c && !!env && discovered.has(env) && ghDelay === GITHUB_MS) || (now() >= ghNext && now() >= (c?.next ?? 0)))
    }
    const found = new Map<string, string | null>()
    /** Per runtime read, whether it holds a link that may be an epic. */
    const held = new Map<string | null, boolean>()
    for (const [id, e] of linked) if (e && !envs.includes(e)) found.set(id, e)
    await Promise.all(
      [null, ...envs].map(async (env) => {
        const swept = take(sweptLinks, env)
        let links: WorktreeLinks[] | null = null
        if (down(env)) dropDone(pendingLinks, env)
        else if (swept) {
          // Newer than a read still out, whose answer must not replace it later.
          if (env) pendingLinks.delete(env)
          links = swept
        }
        else if (!env) links = await readLinks(cli).catch((e: unknown) => (lostLinks(env, e), null))
        else {
          const r = await envRead(pendingLinks, env, () => within(READ_MS, readLinks(cliFor(env))), (e) => lostLinks(env, e))
          if (r?.status === 'fulfilled') links = r.value
          else if (r) lostLinks(env, r.reason)
        }
        if (!links) {
          // A runtime that fails keeps its links, so its epics do not drop out while it is down.
          for (const [id, e] of linked) if (e === env) found.set(id, env)
          return
        }
        linkErrors.delete(env)
        if (env) backoff.delete(env)
        ok.add(`worktrees|${env}`)
        held.set(env, false)
        /** Each linking worktree's path, true when it may still link an epic. */
        const parents = new Map<string, boolean>()
        const epicsAt = new Map<string, string[]>()
        /** Asks once per due check whether a link is an epic, never through a runtime in back-off; one through an environment that misses the budget lands in a later refresh. */
        const check = async (id: string, isEpic: () => Promise<boolean>) => {
          // A check an earlier refresh left out is not waited for again.
          const out = checking.has(id)
          if (!out && due(id, env) && !suspect(env)) {
            const asked = (async () => {
              try {
                linkCheck.set(id, { epic: await isEpic(), next: now() + LINK_RECHECK_MS })
              } catch (e) {
                if (e instanceof CliError && e.code === 'rate_limited') {
                  ghDelay = nextDelay(ghDelay, true)
                  ghNext = now() + ghDelay
                }
                if (linkCheck.get(id)?.error !== message(e)) orca.log(`linked ${id}: ${message(e)}`)
                linkCheck.set(id, { epic: false, next: now() + Math.max(ghDelay, LINK_RECHECK_MS), error: message(e) })
              }
            })().finally(() => checking.delete(id))
            checking.set(id, asked)
          }
          const asked = checking.get(id)
          if (asked && !(env ? await settles(asked, out ? 0 : budget()) : (await asked, true))) void asked.then(() => void (!stopped && refresh()))
          if (linkCheck.get(id)?.epic) found.set(id, env)
        }
        // Side by side: one link's slow check must not hold up the next's.
        await Promise.all(links.filter(linksAny).map(async (l) => {
          const key = `${env}|${l.path}`
          const repo = repoAt.get(key) ?? ((l.projectId && tm.repoOfProject(l.projectId)) || (suspect(env) ? null : await repoRead(env, key, l.path)))
          // A Jira epic shows without a repo too, with no PRs; it is only checked here and read in full by readGitHub.
          for (const j of l.jira) {
            if (j.url) jiraUrls.set(j.key, j.url)
            if (repo) jiraRepos.set(j.key, new Set([...(jiraRepos.get(j.key) ?? []), repo]))
            // The PR list goes out beside the check, only when this refresh reads the epic: a known epic GitHub's gate lets through, or a link whose check is due.
            const known = linkCheck.get(j.key)
            if (repo && visible(j.key) && (known?.epic ? ghDue(j.key, false, force) : due(j.key, env))) void headsOf(reads, env, repo)
            await check(j.key, async () => !!(await jiraOf(reads, env, j.key)))
          }
          const ids = linkIds({ jira: [], issues: l.issues }, repo)
          for (const id of ids) {
            await check(id, async () => {
              const epic = await viaEnv(env, tmFor(env).epic(id))
              if (epic.tickets.length) trackers.set(id, { epic, at: iso() })
              return epic.tickets.length > 0
            })
          }
          const may = linkIds(l, repo).some(mayBeEpic)
          if (may) held.set(env, true)
          parents.set(l.path, may)
          const epics = [...l.jira.map((j) => j.key), ...ids].filter((id) => linkCheck.get(id)?.epic)
          const epic = epics[0]
          epicsAt.set(l.path, epics)
          for (const run of epic ? l.runs : []) {
            tied ||= lineage.get(`${env}|${run}`)?.epic !== epic
            lineage.set(`${env}|${run}`, { epic: epic!, path: l.path })
          }
        }))
        trees.set(env, links.map((l) => ({ id: l.id, path: l.path, parent: l.parent, run: l.run, task: l.task, made: l.runs, epics: epicsAt.get(l.path), identity: l.identity, instanceId: l.instanceId, address: l.address })))
        for (const [key, { path }] of lineage) {
          if (key.startsWith(`${env}|`) && !parents.get(path)) {
            lineage.delete(key)
            tiesRead.delete(key)
            tied = true
          }
        }
      })
    )
    for (const [env, holds] of held) if (env) holds ? linking.add(env) : linking.delete(env)
    linked = found
    return tied
  }

  const ghKey = (id: string, issue: boolean) => (issue ? `issue:${id}` : id)
  /** Whether this refresh reads an epic or issue from GitHub or Jira. An epic with a read error waits for the back-off too, or a rate limit on the first read is retried on every event. */
  const ghDue = (id: string, issue: boolean, all: boolean) => all || now() >= ghNext || (!(issue ? issues : trackers).has(id) && !ghErrors.has(ghKey(id, issue)))

  /** The environment an epic or issue is read through: its run's, its start's, else its linking worktree's. */
  const envFor = (id: string, issue: boolean): string | null =>
    runs.get(id)?.environment ?? (issue ? storedRuns : stored)[id]?.environment ?? (issue || runs.has(id) ? null : linked.get(id)) ?? null

  /** Starts the Jira reads this refresh will make, as the last refresh left them, so they need not wait for the runs and links. */
  function readEarly(reads: Reads, force: boolean) {
    for (const id of new Set([...linked.keys(), ...runs.keys(), ...Object.keys(stored)])) {
      if (!isJiraKey(id) || !visible(id) || !ghDue(id, false, force) || trackerReads.has(id)) continue
      const env = envFor(id, false)
      if (suspect(env)) continue
      void jiraOf(reads, env, id)
      for (const repo of jiraRepos.get(id) ?? []) void headsOf(reads, env, repo)
      for (const p of prsSeen.get(id) ?? []) if (p.env === env) void prsOf(reads, env, p.repo, p.heads)
    }
  }

  async function readGitHub(items: { id: string; issue: boolean }[], all: boolean, reads: Reads) {
    const t = now()
    // A runtime in back-off is not asked: its epics keep their last read and error. Nor is a read still out from an earlier refresh.
    items = items.filter(({ id, issue }) => !trackerReads.has(ghKey(id, issue)) && ghDue(id, issue, all) && !suspect(envFor(id, issue)))
    if (!items.length) return
    let rateLimited = false
    let over = false
    await Promise.all(
      items.map(async ({ id, issue }) => {
        const env = envFor(id, issue)
        const key = ghKey(id, issue)
        const done = (async () => {
          try {
            const read = <T>(p: (t: TaskManager) => Promise<T>) => (env ? within(READ_MS, p(tmFor(env))) : p(tm))
            if (issue) issues.set(id, { issue: await read((t) => t.issue(id)), at: iso() })
            else if (isJiraKey(id)) trackers.set(id, { epic: await readJira(id, env, reads), at: iso() })
            else trackers.set(id, { epic: await read((t) => t.epic(id)), at: iso() })
            ghErrors.delete(key)
          } catch (e) {
            const limited = e instanceof CliError && e.code === 'rate_limited'
            rateLimited ||= limited
            // A late read's rate limit still slows the next round.
            if (limited && over) {
              ghDelay = nextDelay(ghDelay, true)
              ghNext = now() + ghDelay
            }
            const source = (e as { source?: 'jira' }).source ?? 'github'
            const command = e instanceof CliError && e.detail.command
            if (isJiraKey(id) && ghErrors.get(id)?.message !== message(e)) orca.log(`jira ${id}${command ? ` (${command})` : ''}: ${message(e)}`)
            ghErrors.set(key, { source, message: message(e) })
          }
        })().finally(() => trackerReads.delete(key))
        trackerReads.set(key, done)
        // Through an environment, a read that misses its wait is posted by the refresh its answer starts. It waits on its own: the epic's data is what
        // the refresh is for, and the lists' budget is mostly spent by now. One whose lists are still out gets no wait.
        if (!env) await done
        else if (!(await settles(done, pendingRuns.has(env) || pendingLinks.has(env) ? 0 : softMs))) void done.then(() => void (!stopped && refresh()))
      })
    )
    over = true
    if (all || t >= ghNext || rateLimited) {
      ghDelay = nextDelay(ghDelay, rateLimited)
      ghNext = t + ghDelay
    }
  }

  /**
   * A Jira epic with its tickets' PRs, all or nothing: a read without its PRs would log them as new once they came back.
   * shortcut: the repos come from the worktrees that link the epic, so an epic known only from a run objective shows no PRs; read the run's worktree repo when that shows.
   */
  async function readJira(id: string, env: string | null, reads: Reads): Promise<TrackerEpic> {
    const repos = [...(jiraRepos.get(id) ?? [])]
    // The PR lists do not need the epic, so they go out beside it.
    for (const repo of repos) void headsOf(reads, env, repo)
    const read = await jiraOf(reads, env, id).catch((e: unknown) => {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { source: 'jira' })
    })
    if (!read) throw Object.assign(new Error(`${id} is not a Jira epic`), { source: 'jira' })
    if (read.tickets.some((t) => !t.subtasks)) orca.log(`jira ${id}: the subtasks were not read; the last ones stay`)
    const epic = keepSubtasks(read, trackers.get(id)?.epic)
    const seen: { env: string | null; repo: string; heads: PrHead[] }[] = []
    const prs = await Promise.all(
      repos.map(async (repo) => {
        // Only the PRs that name a ticket get their checks and reviews read.
        const mine = (await headsOf(reads, env, repo)).filter((h) => epic.tickets.some((t) => prMatches(t.id, h)))
        if (!mine.length) return []
        seen.push({ env, repo, heads: mine })
        // An early read holds the last list's titles, which `withPrs` matches on.
        const title = new Map(mine.map((h) => [h.number, h.title]))
        return (await prsOf(reads, env, repo, mine)).map((p) => ({ ...p, title: title.get(p.number) ?? p.title }))
      })
    )
    prsSeen.set(id, seen)
    return withPrs(epic, prs.flat())
  }

  async function tick(forceGh: boolean) {
    try {
      await loaded
      const reads = newReads()
      readEarly(reads, forceGh)
      const began = now()
      const timed = async (go: () => Promise<void>) => {
        const t = now()
        await go()
        return now() - t
      }
      // First: it can add the environment both reads below go through.
      const locateMs = await timed(() => within(2 * PROBE_MS, locateFocus()).catch(() => {}))
      budgetEnd = Date.now() + softMs
      // Independent: the links never read the runs.
      // Every refresh reads only the tracked environments; the first, a forced one and a due one start the sweep of the others beside it.
      if (forceGh || sweepNext === 0 || now() >= sweepNext) void sweep().catch((e) => orca.log(`sweep: ${message(e)}`))
      const envs = tracked()
      // After readEarly, whose Jira reads would go through a host that is still down: a forced refresh asks every tracked host again.
      if (forceGh) for (const env of envs) backoff.delete(env)
      let tied = false
      const ok = new Set<string>()
      const held = envs.filter(suspect)
      let [orcaMs, linksMs] = await Promise.all([
        timed(() => readOrca(envs, ok)),
        timed(async () => {
          tied = await readLinked(forceGh, reads, envs, ok)
        }),
        readWork([null, ...envs])
      ])
      // A host that answers again was skipped above.
      const back = held.filter((env) => !suspect(env))
      if (back.length) await readWork(back)
      // A host whose read was skipped or failed stays discovered, or it would drop out until the next sweep.
      for (const env of envs) if (ok.has(`runs|${env}`) && ok.has(`worktrees|${env}`)) discovered.delete(env)
      // A run first tied to an epic by its lanes' worktrees is read now, not a poll later.
      if (tied) orcaMs += await timed(() => readOrca(envs, ok))
      await adoptTasks()
      const kinds = [...runs].map(([id, s]) => [id, s.kind] as const)
      const ids = [...new Set([...kinds.filter(([, k]) => !k).map(([id]) => id), ...Object.keys(stored), ...linked.keys()])].filter(visible)
      const runIds = [...new Set([...kinds.filter(([, k]) => k).map(([id]) => id), ...Object.keys(storedRuns)])].filter(visibleRun)
      const isIssue = (id: string) => (runs.get(id)?.kind ?? (id.startsWith('task:') ? 'task' : 'issue')) === 'issue'
      const ghMs = await timed(() => readGitHub([...ids.map((id) => ({ id, issue: false })), ...runIds.filter(isIssue).map((id) => ({ id, issue: true }))], forceGh, reads))
      const total = now() - began
      if (total > slowTickMs) orca.log(`slow refresh ${total} ms: orca ${locateMs + orcaMs} ms, links ${linksMs} ms, github/jira ${ghMs} ms`)
      const cap = await laneCap()
      const sessionKeys = new Set(Object.keys(sessions))
      const epicRun = (id: string) => (runs.get(id)?.kind ? null : (runs.get(id) ?? null))
      /** No run is known, and a run list or the links that tie a run to the epic did not come. */
      const unread = (id: string) => {
        const env = envFor(id, false)
        // The run list can come in time while the read of the run its lanes tie to the epic is still out.
        const late = () => [...lineage].some(([key, l]) => l.epic === id && tiesRead.get(key) !== id && runsLate.has(key.slice(0, key.indexOf('|'))))
        return !runs.has(id) && (!runsRead.has(env) || orcaErrors.has(env) || linkErrors.has(env) || late())
      }
      const at: typeof ticketAt = new Map()
      // A lane links its ticket, so a ticket with subtasks reads as an epic. Until someone starts it as one, its work stays its parent epic's.
      const inner = new Set(ids.filter((id) => !runs.has(id) && !stored[id] && ids.some((e) => e !== id && trackers.get(e)?.epic?.tickets.some((t) => t.id === id))))
      const started = ids.filter((id) => !inner.has(id))
      const epics: Epic[] = ids.map((id) => {
        const read = trackers.get(id)
        const tracker: TrackerEpic = read?.epic ?? (isJiraKey(id) ? { id, title: id, url: jiraUrls.get(id) ?? '', kind: 'jira', tickets: [] } : { id, title: id, url: tm.parse(id)?.url ?? '', kind: tm.kind, tickets: [] })
        return buildEpic({ unread: unread(id), work: workOf(tracker, epicRun(id), at, started), tracker, run: epicRun(id), stored: stored[id], sessions: sessionKeys, now: now(), cap, lastReadAt: read?.at ?? null, readError: ghErrors.get(id) ?? orcaErrors.get(envFor(id, false)) ?? null })
      })
      ticketAt = at
      epics.sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
      let built: Run[] = runIds.map((id) => {
        const state = runs.get(id)?.kind ? runs.get(id)! : null
        const issue = isIssue(id)
        const read = issue ? issues.get(id) : undefined
        return buildRun({
          id,
          kind: issue ? 'issue' : 'task',
          title: (state && runOfObjective(state.run.objective, state.run.id, tm.parse)?.title) || '',
          issue: read?.issue ?? null,
          run: state,
          stored: storedRuns[id],
          sessions: sessionKeys,
          now: now(),
          lastReadAt: read?.at ?? null,
          readError: (issue ? ghErrors.get(ghKey(id, true)) : undefined) ?? orcaErrors.get(envFor(id, true)) ?? null
        })
      })
      built.sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
      // Only epics read from the task manager feed the log: a placeholder has no tickets yet and would replay them all once read.
      const { events, next } = diffActivity(snapshot, epics.filter((e) => trackers.has(e.id) && !unread(e.id)), iso())
      // An epic whose run was not read keeps its last states, or its lanes would log as started again.
      for (const id of ids) if (unread(id) && snapshot[id]) next[id] = snapshot[id]
      for (const id of Object.keys(next)) if (!visible(id)) delete next[id]
      if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
        snapshot = next
        await save('snapshot', snapshot)
      }
      // An issue not read from GitHub yet has no PRs and would log a false state change.
      const diffed = diffRuns(runSnapshot, built.filter((r) => r.kind === 'task' || issues.has(r.id)), iso())
      for (const id of Object.keys(diffed.next)) if (!visibleRun(id)) delete diffed.next[id]
      if (JSON.stringify(diffed.next) !== JSON.stringify(runSnapshot)) {
        runSnapshot = diffed.next
        await save('runSnapshot', runSnapshot)
      }
      built = built.map((r) => withStepStarts(r, runSnapshot[r.id]))
      if (events.length || diffed.events.length) {
        activity = appendActivity<ActivityEvent | RunActivityEvent>(activity, [...diffed.events, ...events])
        await save('activity', activity)
      }
      const shown = new Set(ids)
      const shownRuns = new Set(runIds)
      const inUse = epics.reduce((n, e) => n + (inner.has(e.id) ? 0 : e.counts.activeLanes), 0) + built.reduce((n, r) => n + r.lanes.filter((l) => l.holdsLane).length, 0)
      all = {
        epics,
        runs: built,
        // Filled by `publish`: they follow the focus.
        workspaces: [],
        lanes: { inUse, cap },
        activity: activity.filter((a) =>
          isRunEvent(a) ? shownRuns.has(a.runId) && a.at > (storedRuns[a.runId]?.removed ?? '') : shown.has(a.epicId) && a.at > (stored[a.epicId]?.removed ?? '')
        )
      }
      // A union: a run whose coordinator closed while its lanes stay open still belongs where the coordinator ran.
      const merged = new Map(Object.entries(homes))
      for (const [id, open] of homesOf(runs)) merged.set(id, [...new Map([...(merged.get(id) ?? []), ...open].map((h) => [`${h.env}|${h.worktreeId}|${h.path}`, h])).values()])
      const kept = Object.fromEntries([...merged].filter(([id]) => shown.has(id) || shownRuns.has(id)))
      if (JSON.stringify(kept) !== JSON.stringify(homes)) {
        homes = kept
        await save('homes', homes)
      }
      hasAll = true
      publish()
      if (!stopped) void Promise.all([showStatusBar(all.epics, all.runs), notify(all.epics, all.runs)])
    } catch (e) {
      orca.log(`refresh: ${message(e)}`)
    }
  }

  /** Reads every tracked runtime's workspaces. A failed or late read keeps the last rows; a late one shows at once and joins its tickets at the next refresh. */
  async function readWork(envs: (string | null)[]) {
    await Promise.all(
      envs.map(async (env) => {
        if (suspect(env)) return
        const out = spaceReads.get(env)
        const read =
          out ??
          viaEnv(env, readSpaces(cliFor(env), env))
            .then(
              (rows) => void (spaces.set(env, rows), spaceAt.set(env, now()), spaceErrors.delete(env)),
              (e: unknown) => {
                if (spaceErrors.get(env) !== message(e)) orca.log(`worktree ps${env ? ` (${env})` : ''}: ${message(e)}`)
                spaceErrors.set(env, message(e))
              }
            )
            .finally(() => spaceReads.delete(env))
        spaceReads.set(env, read)
        if (!env) return read
        // Posted, not refreshed: a host that always answers late would start refresh after refresh.
        if (!(await settles(read, out ? 0 : budget()))) void read.then(() => !stopped && publish())
      })
    )
  }

  const treeOf = (s: Space) => trees.get(s.env)?.find((t) => t.id === s.id)

  /** Whether the run's own session is open in this workspace now. */
  const atCoordinator = (run: OrcaRunState | null | undefined, s: Space): boolean => {
    const pane = run?.run.coordinator ? run.panes?.[run.run.coordinator] : undefined
    return !!pane && (run!.environment ?? null) === s.env && (pane.worktreeId === s.id || pane.path === s.path)
  }

  /**
   * Each ticket's agent, from the workspaces that work it; `at` learns which ticket each workspace works.
   * Only a repo that already holds one of the epic's workspaces is searched: #12 is another ticket elsewhere.
   * A subtask's workspace works its ticket too, unless that ticket was started as an epic (`started`), whose own ticket the subtask then is.
   */
  function workOf(tracker: TrackerEpic, run: OrcaRunState | null, at: typeof ticketAt, started: readonly string[]): Map<string, Work> {
    const found = new Map<string, Space[]>()
    const add = (id: string, s: Space) => found.set(id, [...(found.get(id) ?? []), s])
    const parentOf = new Map(tracker.tickets.filter((t) => !started.includes(t.id)).flatMap((t) => (t.subtasks ?? []).map((s) => [s.id, t.id] as const)))
    const subtasks = tracker.tickets.flatMap((t) => t.subtasks ?? []).filter((s) => parentOf.has(s.id)).map((s) => ({ ...s, prs: [] }))
    for (const [env, rows] of spaces) {
      const ties = (s: Space) => {
        const t = treeOf(s)
        return !!t?.epics?.includes(tracker.id) || (!!t?.run && (t.run === run?.run.id || lineage.get(`${env}|${t.run}`)?.epic === tracker.id)) || atCoordinator(run, s)
      }
      const repos = new Set(rows.filter(ties).map((s) => s.repoId))
      for (const s of rows) {
        if (!s.repoId || !repos.has(s.repoId)) continue
        const task = treeOf(s)?.task
        const title = task ? run?.tasks.find((t) => t.id === task)?.title : null
        const link = { linked: s.linked, branch: null, pr: null }
        // Tickets come first, but a link set in Orca wins over any title: a title can name a ticket and its subtask.
        const ticket = ticketFor(link, tracker.tickets) ?? ticketFor(link, subtasks) ?? ticketFor(s, tracker.tickets, title) ?? ticketFor(s, subtasks, title)
        if (!ticket) continue
        const parent = parentOf.get(ticket.id)
        add(ticket.id, s)
        if (parent) add(parent, s)
        at.set(spaceKey(s), [...(at.get(spaceKey(s)) ?? []), { epic: tracker.id, ticket: parent ?? ticket.id }])
      }
    }
    return new Map([...found].map(([id, own]) => [id, { agent: topAgent(own.flatMap((s) => s.agents)), lastOutputAt: Math.max(0, ...own.map((s) => s.lastOutputAt ?? 0)) || null, pr: own.map((s) => prNow(s.pr)).find(Boolean) ?? null }]))
  }

  /** What each workspace card opens, by its id in the last model posted. */
  const cards = new Map<string, Space>()

  /** The sessions sent `ASK_STEPS`, as `env|terminal`. */
  const asked = new Set<string>()
  /** Never one that coordinates a run the panel shows: that run is its list, and the prompt would make it start a second. */
  const canAsk = (s: Space): boolean => {
    const terminal = topAgent(s.agents)?.terminal
    return !!terminal && ![...runs.values()].some((r) => (r.environment ?? null) === s.env && r.run.coordinator === terminal)
  }

  /**
   * The focused workspace and those made from it, each with the ticket, run or epic that shows it already.
   * A run or epic speaks only for its own session: the others open in that workspace are a card of their own.
   */
  function workspacesOf(mine: ReadonlySet<string>): Model['workspaces'] {
    cards.clear()
    return familyOf(focus, spaces).flatMap((s, i) => {
      const add = (own: Space, shownIn: string | null, id = spaceKey(s)): Model['workspaces'][number] => {
        cards.set(id, own)
        const steps = own.agents.map((a) => a.terminal && todos.get(s.env)?.get(a.terminal)).find(Boolean)
        return { ...workspaceOf(own, i === 0, shownIn), id, ...(steps ? { steps } : canAsk(own) ? { todo: asked.has(`${s.env}|${topAgent(own.agents)!.terminal}`) ? 'asked' : 'ask' } : {}) }
      }
      const at = ticketAt.get(spaceKey(s))?.find((a) => mine.has(a.epic))
      const ticket = at ? all.epics.find((e) => e.id === at.epic)?.tickets.find((t) => t.id === at.ticket) : undefined
      // A closed ticket says nothing of an agent that still works or waits there, nor a failed one of an agent that waits.
      const closed = (ticket?.state === 'Merged' || ticket?.state === 'Canceled') && s.agents.some((a) => a.state !== 'Idle')
      const asks = ticket?.state === 'Failed' && s.agents.some((a) => a.state === 'Needs you')
      if (ticket) return [add(s, closed || asks ? null : ticket.id)]
      // A run stays the card of its workspace after its session closes, unless another session is open there now.
      const wasHome = (id: string) => !s.agents.length && !!homes[id]?.some((h) => h.env === s.env && (h.worktreeId === s.id || h.path === s.path))
      const home =
        all.runs.find((r) => mine.has(r.id) && (atCoordinator(runs.get(r.id), s) || wasHome(r.id))) ??
        all.epics.find((e) => mine.has(e.id) && (treeOf(s)?.epics?.includes(e.id) || atCoordinator(runs.get(e.id), s)))
      if (!home) return s.agents.length || s.pr || s.issue ? [add(s, null)] : []
      const state = runs.get(home.id)
      const pane = state?.run.coordinator ? state.panes?.[state.run.coordinator]?.paneKey : null
      // With no run to name its session, the epic speaks for the one that matters most.
      const first = topAgent(s.agents)
      const isOwn = (a: Space['agents'][number]) => (!state ? a === first : a.terminal === state.run.coordinator || (!!pane && a.paneKey === pane))
      const others = s.agents.filter((a) => !isOwn(a))
      return [
        add({ ...s, agents: s.agents.filter(isOwn) }, home.id),
        ...(others.length ? [add({ ...s, agents: others, issue: null, pr: null }, null, `${spaceKey(s)}|others`)] : [])
      ]
    })
  }

  /** Whether the focused workspace's runtime failed its last read, and when it last answered. */
  function workspacesError(): Model['workspacesError'] {
    if (!focus) return null
    const [root] = familyOf(focus, spaces)
    const env = root ? root.env : resolved(focus, trees).env
    const failed = env === undefined ? [...spaceErrors.keys()][0] : env
    if (failed === undefined || !spaceErrors.has(failed)) return null
    const at = spaceAt.get(failed)
    return { lastReadAt: at ? new Date(at).toISOString() : null }
  }

  /** Posts the focused workspace's part of the last refresh, read with the focus as it is now, so a refresh that began before a switch never posts the old workspace's work. */
  function publish() {
    if (!hasAll) return
    const mine = owned(focus, {
      runs,
      trees,
      lineage,
      homes: Object.entries(homes),
      starts: [...Object.entries(stored), ...Object.entries(storedRuns)].map(([id, s]) => [id, s.workspace] as [string, string | undefined])
    })
    model = {
      epics: all.epics.filter((e) => mine.has(e.id)),
      runs: all.runs.filter((r) => mine.has(r.id)),
      workspaces: workspacesOf(mine),
      workspacesError: workspacesError(),
      lanes: all.lanes,
      activity: all.activity.filter((a) => mine.has(isRunEvent(a) ? a.runId : a.epicId))
    }
    const json = JSON.stringify(model)
    if (json !== posted && !stopped) {
      posted = json
      orca.panels.post('epics.changed', model)
    }
  }

  /**
   * Gives a task run made after a Start the Start's time and label, oldest start first.
   * shortcut: matched by time, not text, so two task starts whose sessions make their runs out of order swap labels; match the text when that shows.
   */
  async function adoptTasks() {
    const fresh = pendingTasks.filter((p) => now() - Date.parse(p.at) < START_GRACE_MS)
    let changed = fresh.length !== pendingTasks.length
    const made = [...runs].filter(([id, s]) => s.kind === 'task' && !storedRuns[id]).sort(([, a], [, b]) => a.run.createdAt.localeCompare(b.run.createdAt))
    for (const [id, s] of made) {
      const i = fresh.findIndex((p) => p.at <= s.run.createdAt)
      if (i < 0) continue
      storedRuns[id] = { startedAt: fresh[i].at, startedBy: 'start', ...(fresh[i].workspace ? { workspace: fresh[i].workspace } : {}) }
      fresh.splice(i, 1)
      changed = true
      await save('runs', storedRuns)
    }
    if (changed) {
      pendingTasks = fresh
      await save('pendingTasks', pendingTasks)
    }
  }

  // One read at a time; calls during a read share one follow-up read.
  let running: Promise<void> | null = null
  let queued: Promise<void> | null = null
  let queuedGh = false
  function refresh(gh = false): Promise<void> {
    if (!running) {
      running = tick(gh).finally(() => {
        running = null
      })
      return running
    }
    queuedGh ||= gh
    queued ??= running.then(() => {
      const g = queuedGh
      queued = null
      queuedGh = false
      return refresh(g)
    })
    return queued
  }

  const schedule = () => {
    if (stopped) return
    timer = setTimeout(() => void refresh().finally(schedule), POLL_MS)
    ;(timer as { unref?: () => void }).unref?.()
  }
  void showStatusBar([])
  const ready = refresh()
  void ready.finally(schedule)

  orca.events.on('agent.status.changed', async (e) => {
    if (e.sessionId && sessions[e.paneKey]?.sessionId !== e.sessionId) {
      sessions[e.paneKey] = { sessionId: e.sessionId, workspaceId: e.workspaceListId ?? e.workspaceId }
      const keys = Object.keys(sessions)
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SESSIONS))) delete sessions[k]
      await save('sessions', sessions)
    }
    await refresh()
  })

  const ticketOf = (given: string) => {
    const ticketId = tm.parse(given)?.id ?? given
    for (const epic of all.epics) {
      const ticket = epic.tickets.find((t) => t.id === ticketId)
      if (ticket) return { epic, ticket, run: runs.get(epic.id) ?? null }
    }
    return null
  }
  const isRunning = (e: Epic) => e.hasOrchestrator && e.end === 'running'

  orca.panels.handle('epics.get', async () => {
    await ready
    return model
  })

  orca.panels.handle('epics.refresh', async () => {
    await refresh(true)
    return model
  })

  /** The focused workspace's context id (Orca CLI lookups), list row id (launches), folder and host; throws a host error, answers null when none is focused. */
  const focused = async (): Promise<{ workspaceId: string; rowId: string; path: string | null; hostId?: string | null; remote?: boolean } | null> => {
    const ctx = await orca.host.call('workspace.readContext', {})
    if (!ctx?.workspaceId) return null
    const { workspaces } = await orca.host.call('workspace.list', {})
    // `identity:wt2:<host>:<instance>` or `identity:<host>/…` names its host; a same-named row on another host is another computer's checkout.
    // An SSH host calls itself `local`, which names no host here: a `local` row with that name is this computer's own clone.
    const parsed = (/^identity:wt2:(.+):[^:]+$/.exec(ctx.workspaceId) ?? /^identity:([^/]+)\//.exec(ctx.workspaceId))?.[1] ?? null
    const host = parsed === 'local' ? null : parsed
    const identity = ctx.workspaceId.startsWith('identity:')
    const byId = workspaces.find((w) => w.id === ctx.workspaceId)
    const named = workspaces.filter((w) => w.branch === ctx.branch && w.name === ctx.displayName)
    const byName = named.find((w) => !host || w.hostId === host)
    // A row that records no host still gives the folder; only a row on another host is another checkout.
    const row = byId ?? byName ?? (host ? named.find((w) => !w.hostId) : undefined)
    // Without a host to tie it to, a name match is not trusted with the launch.
    const rowId = (byId ?? (host ? byName : undefined))?.id ?? ctx.workspaceId
    // An identity's own worktree row knows its folder better than a name match.
    const known = identity && !byId ? resolved({ workspaceId: ctx.workspaceId, rowId, path: null }, trees).path : null
    return { workspaceId: ctx.workspaceId, rowId, path: known ?? row?.path ?? ctx.workspaceId.split('::')[1] ?? null, hostId: row?.hostId, remote: identity && !byId }
  }

  // Orca leaves hostId null when a worktree row records no host, SSH ones included, so the folder decides; an `identity:` workspace that only a name match found is never here.
  const onThisComputer = (ws: { path: string | null; hostId?: string | null; remote?: boolean }) =>
    !ws.remote && (!ws.hostId || ws.hostId === 'local') && !!ws.path && isHere(ws.path)

  /** `owner/repo` of the workspace, or null when it is not a GitHub repo. A workspace on another computer has no folder here, so Orca names its repo. */
  const repoHere = async (ws: { workspaceId: string; path: string | null; hostId?: string | null }): Promise<string | null> => {
    if (!onThisComputer(ws)) {
      const { projectId, environment } = await where(ws.workspaceId).catch((e) => {
        // The panel reads not_found as a missing gh; a missing orca is a plain failure.
        throw e instanceof CliError && e.code === 'not_found' ? new CliError('failed', e.message) : e
      })
      const repo = projectId ? tm.repoOfProject(projectId) : null
      // Orca records no project for some worktrees, the main one included, so gh reads the folder where it lives.
      return repo ?? (environment && ws.path ? tmFor(environment).repoOf(ws.path).catch(() => null) : null)
    }
    return ws.path ? tm.repoOf(ws.path) : null
  }

  const where = async (workspaceId: string): Promise<Location> => {
    await loaded
    const found = located.get(workspaceId) ?? (await locate(cli, workspaceId, undefined, down))
    located.set(workspaceId, found)
    lostUntil.delete(workspaceId)
    if (found.environment && !environments.includes(found.environment)) {
      environments = [...environments, found.environment]
      await save('environments', environments)
    }
    return found
  }

  /** Learns which Orca holds a focused workspace on another computer, so the next reads include that runtime. */
  async function locateFocus() {
    const seq = focusSeq
    const ws = await focused().catch(() => undefined)
    const here = !ws || onThisComputer(ws)
    // An `identity:` workspace takes its folder and environment from the row that holds it in the last lists, before any lookup.
    const at = () => ws && resolved({ workspaceId: ws.workspaceId, rowId: ws.rowId, path: ws.path, env: here ? null : located.get(ws.workspaceId)?.environment }, trees)
    const env = () => at()?.env
    // A host error keeps the last focus; a read that began before a switch only fills in the workspace the switch named.
    const take = () => {
      if (ws === undefined) return
      // A switch landed during this read: the next refresh reads the workspace it named.
      if (seq !== focusSeq && ws?.workspaceId !== focus?.workspaceId) return void ((focusRead = true), refresh())
      focus = at() ?? null
      if (focus) focusSeen.set(focus.workspaceId, focus)
      focusRead = true
    }
    focusEnv = env() ?? null
    take()
    if (here || located.has(ws!.workspaceId) || now() < (lostUntil.get(ws!.workspaceId) ?? 0)) return
    // Set before the lookup: the poll's own time limit can end it first, and the next tick must not start another.
    lostUntil.set(ws!.workspaceId, now() + POLL_MS)
    await where(ws!.workspaceId).catch(() => null)
    focusEnv = env() ?? null
    take()
  }

  orca.events.on('workspace.changed', ({ context }) => {
    const id = context?.workspaceId ?? null
    // A terminal opened, closed or renamed in the same workspace changes nothing here.
    if (id === (focus?.workspaceId ?? null)) return
    focusSeq++
    focus = id ? resolved(focusSeen.get(id) ?? { workspaceId: id, rowId: id, path: null }, trees) : null
    if (focus) focusSeen.set(id!, focus)
    // From memory first, so the old workspace's work is gone at once; the refresh then locates and reads the new one.
    publish()
    // Before the first refresh has read the focus, that refresh reads this one.
    if (focusRead) void refresh()
  })

  /** The focused workspace's repo for a Start list, and the Orca environment to read it through. */
  async function openList<T>(list: (t: TaskManager, repo: string) => Promise<T>): Promise<{ items: T; repo: string } | { error: string; reason: string }> {
    try {
      const ws = await focused()
      if (!ws) return { error: 'no_workspace', reason: 'No workspace is focused.' }
      const repo = await repoHere(ws)
      if (!repo) return { error: 'no_workspace', reason: 'The focused workspace is not a GitHub repo.' }
      const env = onThisComputer(ws) ? null : (located.get(ws.workspaceId)?.environment ?? null)
      return { items: await list(tmFor(env), repo), repo }
    } catch (e) {
      return { error: e instanceof CliError ? e.code : 'failed', reason: message(e) }
    }
  }

  orca.panels.handle('epics.open', async (): Out<'epics.open'> => {
    const got = await openList((t, repo) => t.openEpics(repo))
    return 'error' in got ? got : { epics: got.items, running: all.epics.filter(isRunning).map((e) => e.id), repo: got.repo }
  })

  /** Whether an issue or task run's session is open now. */
  const sessionLive = (id: string) => {
    const s = runs.get(id)
    return !!s?.kind && !!s.run.coordinator && s.run.coordinator in s.terminals
  }

  orca.panels.handle('issues.open', async (): Out<'issues.open'> => {
    const got = await openList((t, repo) => t.openIssues(repo))
    return 'error' in got ? got : { issues: got.items, running: all.runs.filter((r) => sessionLive(r.id)).map((r) => r.id), repo: got.repo }
  })

  type Failure = { error: StartError; reason: string }
  type Here = { ws: NonNullable<Awaited<ReturnType<typeof focused>>>; env: string | null }

  /** The focused workspace and, for one on another computer, the environment that holds it. */
  async function focusedHere(none: string): Promise<Here | Failure> {
    let ws: Awaited<ReturnType<typeof focused>> = null
    try {
      ws = await focused()
    } catch {}
    if (!ws) return { error: 'no_workspace', reason: none }
    if (onThisComputer(ws)) return { ws, env: null }
    // Without its environment, the read would use this computer's gh and GitHub login.
    try {
      return { ws, env: (await where(ws.workspaceId)).environment }
    } catch (e) {
      return { error: 'no_workspace', reason: message(e) }
    }
  }

  /** Null when the focused workspace is a checkout of `repo`. */
  async function notIn(ws: Here['ws'], repo: string): Promise<Failure | null> {
    let here: string | null = null
    try {
      here = await repoHere(ws)
    } catch (e) {
      if (e instanceof CliError && e.code !== 'failed') return { error: e.code, reason: message(e) }
      if (!onThisComputer(ws)) return { error: 'no_workspace', reason: message(e) }
    }
    return here?.toLowerCase() === repo.toLowerCase() ? null : { error: 'no_workspace', reason: `The focused workspace is ${here ?? 'not a GitHub repo'}. Open a workspace of ${repo} first.` }
  }

  /** A start without a run yet counts as running for a while, so a second press does not launch twice. */
  const justStarted = (mine: StoredEpic | StoredRun | undefined, run: OrcaRunState | undefined) =>
    !!mine?.startedAt && now() - Date.parse(mine.startedAt) < START_GRACE_MS && !(run && run.run.createdAt >= mine.startedAt)

  /** Launches with the list row id, then once with the context id when Orca says it has no workspace with the first. */
  async function launch(ws: Here['ws'], prompt: string): Promise<Failure | null> {
    let reason = ''
    for (const workspaceId of new Set([ws.rowId, ws.workspaceId])) {
      try {
        await orca.host.call('agent.launch', { workspaceId, agent: 'claude', prompt })
        return null
      } catch (e) {
        orca.log(`agent.launch ${workspaceId}: ${message(e)}`)
        reason = message(e)
        // Any other error, a timeout above all, may come after the agent started; a retry would start a second one.
        if (!/no workspace/i.test(reason)) break
      }
    }
    return { error: 'launch_failed', reason }
  }

  /** One start per id at a time, epics and issues alike. */
  const starting = new Set<string>()
  async function once<T>(id: string, go: () => Promise<T>): Promise<T | Failure> {
    if (starting.has(id)) return { error: 'already_running', reason: `${id} is starting.` }
    starting.add(id)
    try {
      return await go()
    } finally {
      starting.delete(id)
    }
  }

  orca.panels.handle('epic.start', async ({ epicId, notes }): Out<'epic.start'> => {
    const parsed = tm.parse(epicId)
    if (!parsed) return { error: 'invalid_epic', reason: `Not an epic link or id: ${epicId}` }
    return once(parsed.id, () => startEpic(parsed, notes))
  })

  async function startEpic(parsed: { id: string; url: string }, notes: string | undefined): Out<'epic.start'> {
    const here = await focusedHere('Open a workspace of the epic’s repo first.')
    if ('error' in here) return here
    const { ws, env } = here
    let epic: TrackerEpic
    try {
      epic = await tmFor(env).epic(parsed.id)
    } catch (e) {
      return { error: e instanceof CliError && e.code === 'rate_limited' ? 'rate_limited' : 'invalid_epic', reason: message(e) }
    }
    if (!epic.tickets.length) return { error: 'invalid_epic', reason: `${parsed.id} has no sub-issues.` }
    if (all.epics.some((e) => e.id === parsed.id && isRunning(e))) return { error: 'already_running', reason: `${parsed.id} already has an orchestrator.` }
    const mine = stored[parsed.id]
    if (justStarted(mine, runs.get(parsed.id))) return { error: 'already_running', reason: `${parsed.id} was started a moment ago.` }
    const wrong = await notIn(ws, parsed.id.slice(0, parsed.id.lastIndexOf('#')))
    if (wrong) return wrong
    const skill = await orchestratorSkill()
    const at = iso()
    const failed = await launch(ws, promptFor(epic.url, { skill, cap: await laneCap(), notes }))
    if (failed) return failed
    trackers.set(parsed.id, { epic, at: iso() })
    ghErrors.delete(parsed.id)
    stored[parsed.id] = { startedAt: at, startedBy: 'start-epic', workspace: ws.workspaceId, ...(mine?.removed ? { removed: mine.removed } : {}), ...(env ? { environment: env } : {}) }
    await save('epics', stored)
    await refresh()
    return { started: true }
  }

  orca.panels.handle('run.start', async (input): Out<'run.start'> => {
    if (input.kind === 'task') {
      const text = input.text?.trim()
      if (!text) return { error: 'invalid_task', reason: 'Describe the task.' }
      return once(`task:${text}`, () => startTask(text, input.notes))
    }
    const parsed = tm.parse(input.issueId ?? '')
    if (!parsed) return { error: 'invalid_issue', reason: `Not an issue link or id: ${input.issueId}` }
    return once(parsed.id, () => startIssue(parsed.id, input.notes))
  })

  async function startIssue(id: string, notes: string | undefined): Out<'run.start'> {
    const here = await focusedHere('Open a workspace of the issue’s repo first.')
    if ('error' in here) return here
    const { ws, env } = here
    let issue: TrackerIssue
    try {
      issue = await tmFor(env).issue(id)
    } catch (e) {
      return { error: e instanceof CliError && e.code === 'rate_limited' ? 'rate_limited' : 'invalid_issue', reason: message(e) }
    }
    if (!issue.open) return { error: 'invalid_issue', reason: `${id} is closed.` }
    if (issue.epic) return { error: 'invalid_issue', reason: 'This issue is an epic. Use the Epic tab.' }
    if (sessionLive(id)) return { error: 'already_running', reason: `${id} already has a session.` }
    const mine = storedRuns[id]
    if (justStarted(mine, runs.get(id))) return { error: 'already_running', reason: `${id} was started a moment ago.` }
    const wrong = await notIn(ws, id.slice(0, id.lastIndexOf('#')))
    if (wrong) return wrong
    const at = iso()
    const failed = await launch(ws, runPromptFor({ kind: 'issue', url: issue.url, number: issue.number, title: issue.title }, notes))
    if (failed) return failed
    issues.set(id, { issue, at: iso() })
    ghErrors.delete(ghKey(id, true))
    storedRuns[id] = { startedAt: at, startedBy: 'start', workspace: ws.workspaceId, ...(mine?.removed ? { removed: mine.removed } : {}), ...(env ? { environment: env } : {}) }
    await save('runs', storedRuns)
    await refresh()
    return { started: true }
  }

  /** shortcut: a task has no id until its session makes its run, so it shows from then on, and a start waits in `pendingTasks` keyed by its text. */
  async function startTask(text: string, notes: string | undefined): Out<'run.start'> {
    if (pendingTasks.some((p) => p.text === text && now() - Date.parse(p.at) < START_GRACE_MS)) return { error: 'already_running', reason: 'This task was started a moment ago.' }
    const here = await focusedHere('Open a workspace first.')
    if ('error' in here) return here
    const at = iso()
    const failed = await launch(here.ws, runPromptFor({ kind: 'task', text }, notes))
    if (failed) return failed
    pendingTasks = [...pendingTasks, { text, at, workspace: here.ws.workspaceId }]
    await save('pendingTasks', pendingTasks)
    await refresh()
    return { started: true }
  }

  orca.panels.handle('epic.remove', async ({ epicId: given }): Out<'epic.remove'> => {
    const epicId = tm.parse(given)?.id ?? given
    stored[epicId] = { removed: iso() }
    delete snapshot[epicId]
    await save('epics', stored)
    await save('snapshot', snapshot)
    await refresh()
    return { removed: true }
  })

  orca.panels.handle('run.remove', async ({ runId: given }): Out<'run.remove'> => {
    const runId = given.startsWith('task:') ? given : (tm.parse(given)?.id ?? given)
    storedRuns[runId] = { removed: iso() }
    delete runSnapshot[runId]
    await save('runs', storedRuns)
    await save('runSnapshot', runSnapshot)
    await refresh()
    return { removed: true }
  })

  /** An issue or task run's Orca state, by its id or an issue link. */
  const runState = (given: string) => {
    const s = runs.get(given.startsWith('task:') ? given : (tm.parse(given)?.id ?? given))
    return s?.kind ? s : null
  }
  /** A run's lane worker: the task's current try. */
  const laneWorker = (s: OrcaRunState, taskId: string): OrcaWorker | null => {
    const tries = s.workers.filter((w) => w.taskId === taskId)
    return tries.find((w) => w.dispatchId === s.tasks.find((t) => t.id === taskId)?.dispatchId) ?? tries.at(-1) ?? null
  }

  async function answer(run: OrcaRunState, worker: OrcaWorker | null, text: string, none: string): Out<'reply.send'> {
    const ask = worker && questionOf(run, worker)?.replySupported ? currentAsks(run, worker).find((a) => a.kind === 'question') : undefined
    if (!ask || !run.run.coordinator) return { sent: false, reason: none }
    try {
      await orcaCli(cliFor(run.environment), ['orchestration', 'reply', '--id', ask.id, '--body', text, '--from', run.run.coordinator])
    } catch (e) {
      return { sent: false, reason: message(e) }
    }
    void refresh()
    return { sent: true }
  }

  orca.panels.handle('reply.send', async ({ ticketId, runId, laneId, text }): Out<'reply.send'> => {
    if (!text?.trim()) return { sent: false, reason: 'The reply is empty.' }
    if (runId) {
      const s = runState(runId)
      const none = 'This run has no question to answer here. Open its session to reply.'
      if (!s) return { sent: false, reason: none }
      // Without a lane, the run's question is its first lane's that asks; the session's own wait is answered in the session.
      const workers = laneId ? [laneWorker(s, laneId)] : s.tasks.map((t) => laneWorker(s, t.id))
      return answer(s, workers.find((w) => w && questionOf(s, w)?.replySupported) ?? null, text, none)
    }
    const found = ticketOf(ticketId ?? '')
    if (!found?.run || !found.ticket.question?.replySupported) return { sent: false, reason: 'This ticket has no question to answer.' }
    return answer(found.run, laneOf(found.run, found.ticket).worker, text, 'This ticket has no question to answer.')
  })

  /** Shows a terminal, or resumes the pane's stored agent session once the terminal is gone. */
  async function show(environment: string | null | undefined, handle: string | null | undefined, paneKey: string | null | undefined, reason: string): Out<'session.open'> {
    if (handle) {
      try {
        await orcaCli(cliFor(environment), ['terminal', 'switch', '--terminal', handle])
        return { opened: true }
      } catch (e) {
        reason = message(e)
      }
    }
    const session = paneKey ? sessions[paneKey] : undefined
    if (session?.workspaceId) {
      try {
        await orca.host.call('agent.resume', { workspaceId: session.workspaceId, agent: 'claude', sessionId: session.sessionId })
        return { opened: true }
      } catch (e) {
        reason = message(e)
      }
    }
    return { opened: false, reason }
  }

  /** Shows the session that speaks for these workspaces; null when none is open there. */
  const showAgent = (own: Space[]): Out<'session.open'> | null => {
    const agent = topAgent(own.flatMap((s) => s.agents))
    return agent?.terminal ? show(own.find((s) => s.agents.includes(agent))!.env, agent.terminal, agent.paneKey, '') : null
  }

  orca.panels.handle('session.open', async ({ kind, ticketId, epicId, runId, laneId, workspaceId }): Out<'session.open'> => {
    const everywhere = [...spaces.values()].flat()
    if (kind === 'workspace') return showAgent([...cards].filter(([id]) => id === workspaceId).map(([, s]) => s)) ?? { opened: false, reason: 'This workspace has no session.' }
    if (runId) {
      const s = runState(runId)
      if (kind === 'lane') {
        const w = s && laneId ? laneWorker(s, laneId) : null
        return show(s?.environment, w?.terminal, w && s?.dispatches[w.dispatchId]?.paneKey, 'This lane has no session.')
      }
      // shortcut: the session's pane key comes from its open terminal, so once that is gone there is nothing to resume; keep it in storage when that shows.
      const handle = s?.run.coordinator
      return show(s?.environment, handle, handle ? s?.panes?.[handle]?.paneKey : null, 'This run has no session.')
    }
    const found = kind === 'lane' && ticketId ? ticketOf(ticketId) : null
    // The session in the ticket's workspace comes before the lane's own, which closes when a later task takes over.
    const here = found && showAgent(everywhere.filter((s) => ticketAt.get(spaceKey(s))?.some((a) => a.ticket === found.ticket.id)))
    if (here) return here
    const lane = found?.run ? laneOf(found.run, found.ticket).worker : null
    const handleRun = kind === 'lane' ? found?.run : epicId ? runs.get(tm.parse(epicId)?.id ?? epicId) : null
    const handle = kind === 'lane' ? lane?.terminal : handleRun?.run.coordinator
    // shortcut: only a lane falls back to agent.resume; the orchestrator's pane key is not in the run, add it when the Mac run shows one.
    const paneKey = lane && found?.run?.dispatches[lane.dispatchId]?.paneKey
    return show(handleRun?.environment, handle, paneKey, kind === 'lane' ? 'This ticket has no lane session.' : 'This epic has no orchestrator session.')
  })

  orca.panels.handle('steps.ask', async ({ workspaceId }): Out<'steps.ask'> => {
    const card = cards.get(workspaceId)
    const terminal = card && topAgent(card.agents)?.terminal
    const none = { sent: false as const, reason: 'This workspace has no session.' }
    if (!terminal) return none
    if (!canAsk(card)) return { sent: false, reason: 'This session already has a list.' }
    try {
      // Read again now: text and Enter sent to a session that waits on a permission prompt would answer the prompt.
      const c = cliFor(card.env)
      const [rows, { panes }] = await viaEnv(card.env, Promise.all([readSpaces(c, card.env), readTerminalList(c)]))
      const agent = rows.flatMap((s) => s.agents).find((a) => a.terminal === terminal)
      // Without an agent in it, the terminal is a shell, and a shell would run the prompt.
      if (!agent || !panes[terminal]?.agent) return none
      if (agent.state === 'Needs you') return { sent: false, reason: 'The session waits for you. Answer it first.' }
      await orcaCli(c, ['terminal', 'send', '--terminal', terminal, '--text', ASK_STEPS, '--enter'])
      asked.add(`${card.env}|${terminal}`)
      publish()
      return { sent: true }
    } catch (e) {
      return { sent: false, reason: message(e) }
    }
  })

  orca.panels.handle('link.open', async ({ url }): Out<'link.open'> => {
    if (!/^https?:\/\//i.test(url ?? '')) return { opened: false, reason: 'Not a web link.' }
    if (!focus) return { opened: false, reason: 'No workspace is focused.' }
    // The host's own row first: an `identity:` id names the host as this computer does, and the host, which calls itself `local`, does not find it.
    const [row] = familyOf(focus, spaces)
    const at = resolved(focus, trees)
    const env = row ? row.env : at.env
    if (down(env)) return { opened: false, reason: 'This host does not answer.' }
    try {
      const to = ['--url', url, '--worktree', selectorOf(row?.id ?? at.workspaceId)]
      const create = ['tab', 'create', ...to, '--focus']
      // Orca gives a host's command the desktop's browser only when it runs on the host, so it goes over SSH and never as `--environment`.
      const onHost: Cli = (tool, args) => cli(tool, args, { environment: env! })
      // A paired server without SSH has only `open-url`; when that fails too, the first reason is the one to act on.
      const open = env ? orcaCli(onHost, create).catch((e) => orcaCli(cliFor(env), ['open-url', ...to]).catch(() => Promise.reject(e))) : orcaCli(cli, create)
      await within(LINK_MS, open)
      return { opened: true }
    } catch (e) {
      orca.log(`link: ${message(e)}`)
      return { opened: false, reason: message(e) }
    }
  })

  orca.panels.handle('settings.skill', async () => ({ skill: await orchestratorSkill() }))

  registerStartEpic(orca)

  return {
    stop() {
      stopped = true
      clearTimeout(timer)
    }
  }
}
