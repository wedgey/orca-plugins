import { existsSync } from 'node:fs'
import type { PluginRequests } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { isRunEvent, type ActivityEvent, type Epic, type Model, type ReadError, type Run, type RunActivityEvent, type StartError } from '../model/types'
import { registerStartEpic } from './start-epic'
import { appendActivity, diffActivity, type Snapshot } from './activity'
import { buildEpic, currentAsks, laneOf, questionOf, type StoredEpic } from './build'
import { CliError, type Cli } from './cli'
import { CONTRACT } from './contract-copy'
import { gitHub, listPrHeads, readPrs, type PrHead, type TaskManager, type TitledPr, type TrackerEpic, type TrackerIssue } from './github'
import { isJiraKey, jiraEpic, parseJiraUrl, prMatches, withPrs } from './jira'
import { notifier } from './notifications'
import { locate, within, orca as orcaCli, readAgents, readLinks, readRun, readRuns, readTerminalList, type Location, type OrcaDispatch, type OrcaRunState, type OrcaWorker } from './orca'
import { buildRun, diffRuns, runOfObjective, runPromptFor, withStepStarts, type RunSnapshot, type StoredRun } from './runs'
import { statusBar } from './status-bar'

export const POLL_MS = 30_000
export const GITHUB_MS = 30_000
export const MAX_POLL_MS = 480_000
/** One runtime's whole read; an offline environment must not hold up the others for the CLI's 30 s timeout. */
const READ_MS = 15_000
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

/** The orchestrator's first prompt: the skill to load, the contract, the epic, the lane cap, the person's notes. */
export const promptFor = (url: string, { skill, cap, notes }: { skill: string | null; cap: number; notes?: string }): string =>
  [skill && `Load skill ${skill} first.`, CONTRACT.trim(), `Epic: ${url}`, `Lane cap: ${cap}`, notes?.trim() && `Notes:\n${notes.trim()}`]
    .filter(Boolean)
    .join('\n\n')

type Out<K extends keyof PluginRequests> = Promise<PluginRequests[K]['output']>
type Session = { sessionId: string; workspaceId: string | null }
/** `isHere` says whether a folder is on this computer; tests fake it. */
type Deps = { cli: Cli; now: () => number; tm?: TaskManager; isHere?: (path: string) => boolean }

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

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

export function start(orca: OrcaWorkerApi, { cli, now, tm = gitHub(cli), isHere = existsSync }: Deps): { stop(): void } {
  const iso = () => new Date(now()).toISOString()
  let stored: Record<string, StoredEpic> = {}
  let storedRuns: Record<string, StoredRun> = {}
  /** Task starts whose session has not made its run yet: a task has no id until then. */
  let pendingTasks: { text: string; at: string }[] = []
  let activity: (ActivityEvent | RunActivityEvent)[] = []
  let snapshot: Snapshot = {}
  let runSnapshot: RunSnapshot = {}
  let sessions: Record<string, Session> = {}
  /** Every Orca run the panel shows, epics' and issue or task runs' (`kind` set), by id. */
  const runs = new Map<string, OrcaRunState>()
  const issues = new Map<string, { issue: TrackerIssue; at: string }>()
  /** Each runtime's read error; null keys this computer's Orca. */
  const orcaErrors = new Map<string | null, ReadError>()
  const trackers = new Map<string, { epic: TrackerEpic; at: string }>()
  const ghErrors = new Map<string, ReadError>()
  /** Epics a live worktree links, by id, with the environment whose Orca holds that worktree. */
  let linked = new Map<string, string | null>()
  /** Whether a linked issue is an epic, and when a "no" or a failed check may ask GitHub again. */
  const linkCheck = new Map<string, { epic: boolean; next: number; error?: string }>()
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
  const cliFor = (environment: string | null | undefined): Cli =>
    environment ? (tool, args, options) => (tool === 'orca' ? cli(tool, [...args, '--environment', environment], options) : cli(tool, args, { ...options, environment })) : cli
  const tmFor = (environment: string | null | undefined): TaskManager => (environment ? gitHub(cliFor(environment)) : tm)
  const viaEnv = <T>(env: string | null, p: Promise<T>) => (env ? within(READ_MS, p) : p)
  const jiraOf = (reads: Reads, env: string | null, id: string) => shared(reads.jira, `${env}|${id}`, () => viaEnv(env, jiraEpic(cliFor(env), id)))
  const headsOf = (reads: Reads, env: string | null, repo: string) => shared(reads.heads, `${env}|${repo}`, () => viaEnv(env, listPrHeads(cliFor(env), repo)))
  /** Keyed by the PR numbers: a read started for the last refresh's matches serves this one only while they stay the same. */
  const prsOf = (reads: Reads, env: string | null, repo: string, heads: PrHead[]) =>
    shared(reads.prs, `${env}|${repo}|${heads.map((h) => h.number).sort((a, b) => a - b)}`, () => viaEnv(env, readPrs(cliFor(env), repo, heads)))
  /** Each Jira epic's last matched PRs per environment and repo, which the next refresh reads early. */
  const prsSeen = new Map<string, { env: string | null; repo: string; heads: PrHead[] }[]>()
  let model: Model = { epics: [], runs: [], lanes: { inUse: 0, cap: DEFAULT_CAP }, activity: [] }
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

  async function readOrca() {
    try {
      const runtimes = [null, ...environments]
      const read = await Promise.all(
        runtimes.map((env) => (env ? within(READ_MS, readRuntime(env)) : readRuntime(env)).then((states) => ({ env, states }), (e: unknown) => ({ env, error: e })))
      )
      const newest = new Map<string, OrcaRunState>()
      const keep = (id: string, state: OrcaRunState) => {
        if (!newest.has(id) || newest.get(id)!.run.createdAt < state.run.createdAt) newest.set(id, state)
      }
      for (const r of read) {
        if ('states' in r) {
          for (const [id, state] of r.states) keep(id, state)
          orcaErrors.delete(r.env)
        } else {
          // A runtime that fails keeps its last runs, so its epics do not lose their lanes while it is down.
          for (const [id, state] of runs) if ((state.environment ?? null) === r.env) keep(id, state)
          orcaErrors.set(r.env, { source: 'orca', message: message(r.error) })
        }
      }
      runs.clear()
      for (const [id, state] of newest) if (!removedBefore(id, state)) runs.set(id, state)
    } catch (e) {
      orcaErrors.set(null, { source: 'orca', message: message(e) })
    }
  }

  /** One Orca runtime's runs, each epic's, issue's and task's newest, tagged with the runtime. */
  async function readRuntime(environment: string | null): Promise<Map<string, OrcaRunState>> {
    const c = cliFor(environment)
    // The last refresh's runs here are read beside the run list; one that is no longer its id's newest run is read again below.
    const last = [...runs.values()].filter((s) => (s.environment ?? null) === environment)
    const early = new Map<string, Promise<OrcaRunState>>()
    for (const s of last) shared(early, s.run.id, () => readRun(c, s.run, {}, dispatchCache))
    const earlyAgents = last.some((s) => s.kind) ? readAgents(c) : null
    earlyAgents?.catch(() => {})
    const [all, { last: terminals, panes }] = await Promise.all([readRuns(c), readTerminalList(c)])
    const newest = new Map<string, { run: (typeof all)[number]; kind?: 'issue' | 'task' }>()
    for (const r of all) {
      // The run prefix comes first: a task's text can hold an issue link that the epic parse would take.
      const named = runOfObjective(r.objective, r.id, tm.parse)
      const words = r.objective.split(/\s+/)
      const id = named ? named.id : (words.map((w) => tm.parse(w)?.id).find(Boolean) ?? words.map(jiraLink).find(Boolean))
      if (id && (!newest.has(id) || newest.get(id)!.run.createdAt < r.createdAt)) newest.set(id, { run: r, kind: named?.kind })
    }
    for (const [id, n] of newest) if (removedBefore(id, n)) newest.delete(id)
    const agents = [...newest.values()].some((n) => n.kind) ? await (earlyAgents ?? readAgents(c)).catch((e) => (orca.log(`agent list: ${message(e)}`), {})) : {}
    const states = await Promise.all(
      [...newest].map(async ([id, { run, kind }]) => {
        const state = await (early.get(run.id) ?? readRun(c, run, terminals, dispatchCache))
        // An early read holds the last list's run and no terminals; this refresh's replace them.
        return [id, { ...state, run, terminals, environment, ...(kind && { kind, panes, agents }) }] as const
      })
    )
    return new Map(states)
  }

  const jiraLink = (word: string) => {
    const j = parseJiraUrl(word)
    if (j) jiraUrls.set(j.id, j.url)
    return j?.id
  }

  /** Every epic that a live worktree on any runtime links; a linked plain issue is not tracked. */
  async function readLinked(force: boolean, reads: Reads) {
    // The check shares the GitHub back-off, so a rate limit stops it too.
    const due = (id: string) => {
      const c = linkCheck.get(id)
      return !c?.epic && (force || (now() >= ghNext && now() >= (c?.next ?? 0)))
    }
    const found = new Map<string, string | null>()
    await Promise.all(
      [null, ...environments].map(async (env) => {
        const links = await (env ? within(READ_MS, readLinks(cliFor(env))) : readLinks(cli)).catch((e: unknown) => {
          if (linkErrors.get(env) !== message(e)) orca.log(`worktree list${env ? ` (${env})` : ''}: ${message(e)}`)
          linkErrors.set(env, message(e))
          return null
        })
        if (!links) {
          // A runtime that fails keeps its links, so its epics do not drop out while it is down.
          for (const [id, e] of linked) if (e === env) found.set(id, env)
          return
        }
        linkErrors.delete(env)
        /** Asks once per due check whether a link is an epic. */
        const check = async (id: string, isEpic: () => Promise<boolean>) => {
          if (due(id)) {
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
          }
          if (linkCheck.get(id)?.epic) found.set(id, env)
        }
        for (const l of links) {
          const key = `${env}|${l.path}`
          const repo = repoAt.get(key) ?? ((l.projectId && tm.repoOfProject(l.projectId)) || (await viaEnv(env, tmFor(env).repoOf(l.path)).catch(() => null)))
          if (repo) repoAt.set(key, repo)
          // A Jira epic shows without a repo too, with no PRs; it is only checked here and read in full by readGitHub.
          for (const j of l.jira) {
            if (j.url) jiraUrls.set(j.key, j.url)
            if (repo) jiraRepos.set(j.key, new Set([...(jiraRepos.get(j.key) ?? []), repo]))
            // The PR list goes out beside the check, only when this refresh reads the epic: a known epic GitHub's gate lets through, or a link whose check is due.
            const known = linkCheck.get(j.key)
            if (repo && visible(j.key) && (known?.epic ? ghDue(j.key, false, force) : due(j.key))) void headsOf(reads, env, repo)
            await check(j.key, async () => !!(await jiraOf(reads, env, j.key)))
          }
          if (!repo) continue
          for (const n of l.issues) {
            const id = tm.parse(`${repo}#${n}`)?.id
            if (!id) continue
            await check(id, async () => {
              const epic = await viaEnv(env, tmFor(env).epic(id))
              if (epic.tickets.length) trackers.set(id, { epic, at: iso() })
              return epic.tickets.length > 0
            })
          }
        }
      })
    )
    linked = found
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
      if (!isJiraKey(id) || !visible(id) || !ghDue(id, false, force)) continue
      const env = envFor(id, false)
      void jiraOf(reads, env, id)
      for (const repo of jiraRepos.get(id) ?? []) void headsOf(reads, env, repo)
      for (const p of prsSeen.get(id) ?? []) if (p.env === env) void prsOf(reads, env, p.repo, p.heads)
    }
  }

  async function readGitHub(items: { id: string; issue: boolean }[], all: boolean, reads: Reads) {
    const t = now()
    items = items.filter(({ id, issue }) => ghDue(id, issue, all))
    if (!items.length) return
    let rateLimited = false
    await Promise.all(
      items.map(async ({ id, issue }) => {
        try {
          const env = envFor(id, issue)
          const read = <T>(p: (t: TaskManager) => Promise<T>) => (env ? within(READ_MS, p(tmFor(env))) : p(tm))
          if (issue) issues.set(id, { issue: await read((t) => t.issue(id)), at: iso() })
          else if (isJiraKey(id)) trackers.set(id, { epic: await readJira(id, env, reads), at: iso() })
          else trackers.set(id, { epic: await read((t) => t.epic(id)), at: iso() })
          ghErrors.delete(ghKey(id, issue))
        } catch (e) {
          rateLimited ||= e instanceof CliError && e.code === 'rate_limited'
          const source = (e as { source?: 'jira' }).source ?? 'github'
          if (isJiraKey(id) && ghErrors.get(id)?.message !== message(e)) orca.log(`jira ${id}: ${message(e)}`)
          ghErrors.set(ghKey(id, issue), { source, message: message(e) })
        }
      })
    )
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
    const epic = await jiraOf(reads, env, id).catch((e: unknown) => {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { source: 'jira' })
    })
    if (!epic) throw Object.assign(new Error(`${id} is not a Jira epic`), { source: 'jira' })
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
      // Independent: the links never read the runs.
      const [orcaMs, linksMs] = await Promise.all([
        timed(async () => {
          await readOrca()
          await adoptTasks()
        }),
        timed(() => readLinked(forceGh, reads))
      ])
      const kinds = [...runs].map(([id, s]) => [id, s.kind] as const)
      const ids = [...new Set([...kinds.filter(([, k]) => !k).map(([id]) => id), ...Object.keys(stored), ...linked.keys()])].filter(visible)
      const runIds = [...new Set([...kinds.filter(([, k]) => k).map(([id]) => id), ...Object.keys(storedRuns)])].filter(visibleRun)
      const isIssue = (id: string) => (runs.get(id)?.kind ?? (id.startsWith('task:') ? 'task' : 'issue')) === 'issue'
      const ghMs = await timed(() => readGitHub([...ids.map((id) => ({ id, issue: false })), ...runIds.filter(isIssue).map((id) => ({ id, issue: true }))], forceGh, reads))
      const total = now() - began
      if (total > SLOW_TICK_MS) orca.log(`slow refresh ${total} ms: orca ${locateMs + orcaMs} ms, links ${linksMs} ms, github/jira ${ghMs} ms`)
      const cap = await laneCap()
      const sessionKeys = new Set(Object.keys(sessions))
      const epicRun = (id: string) => (runs.get(id)?.kind ? null : (runs.get(id) ?? null))
      const epics: Epic[] = ids.map((id) => {
        const read = trackers.get(id)
        const tracker: TrackerEpic = read?.epic ?? (isJiraKey(id) ? { id, title: id, url: jiraUrls.get(id) ?? '', kind: 'jira', tickets: [] } : { id, title: id, url: tm.parse(id)?.url ?? '', kind: tm.kind, tickets: [] })
        return buildEpic({ tracker, run: epicRun(id), stored: stored[id], sessions: sessionKeys, now: now(), cap, lastReadAt: read?.at ?? null, readError: ghErrors.get(id) ?? orcaErrors.get(epicRun(id)?.environment ?? null) ?? null })
      })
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
          readError: (issue ? ghErrors.get(ghKey(id, true)) : undefined) ?? orcaErrors.get(state?.environment ?? null) ?? null
        })
      })
      built.sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
      // Only epics read from the task manager feed the log: a placeholder has no tickets yet and would replay them all once read.
      const { events, next } = diffActivity(snapshot, epics.filter((e) => trackers.has(e.id)), iso())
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
      const inUse = epics.reduce((n, e) => n + e.counts.activeLanes, 0) + built.reduce((n, r) => n + r.lanes.filter((l) => l.holdsLane).length, 0)
      model = {
        epics,
        runs: built,
        lanes: { inUse, cap },
        activity: activity.filter((a) =>
          isRunEvent(a) ? shownRuns.has(a.runId) && a.at > (storedRuns[a.runId]?.removed ?? '') : shown.has(a.epicId) && a.at > (stored[a.epicId]?.removed ?? '')
        )
      }
      const json = JSON.stringify(model)
      if (json !== posted && !stopped) {
        posted = json
        orca.panels.post('epics.changed', model)
      }
      if (!stopped) void Promise.all([showStatusBar(model.epics, model.runs), notify(model.epics, model.runs)])
    } catch (e) {
      orca.log(`refresh: ${message(e)}`)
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
      storedRuns[id] = { startedAt: fresh[i].at, startedBy: 'start' }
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
    for (const epic of model.epics) {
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
  const focused = async (): Promise<{ workspaceId: string; rowId: string; path: string | null; hostId?: string | null } | null> => {
    const ctx = await orca.host.call('workspace.readContext', {})
    if (!ctx?.workspaceId) return null
    const { workspaces } = await orca.host.call('workspace.list', {})
    // `identity:<host>/…` names its host; a same-named row on another host is another computer's checkout.
    const host = /^identity:([^/]+)\//.exec(ctx.workspaceId)?.[1] ?? null
    const byId = workspaces.find((w) => w.id === ctx.workspaceId)
    const byName = workspaces.find((w) => w.branch === ctx.branch && w.name === ctx.displayName && (!host || w.hostId === host))
    const row = byId ?? byName
    // Without a host to tie it to, a name match is not trusted with the launch.
    const rowId = (byId ?? (host ? byName : undefined))?.id ?? ctx.workspaceId
    return { workspaceId: ctx.workspaceId, rowId, path: row?.path ?? ctx.workspaceId.split('::')[1] ?? null, hostId: row?.hostId }
  }

  // Orca leaves hostId null when a worktree row records no host, SSH ones included, so the folder decides.
  const onThisComputer = (ws: { path: string | null; hostId?: string | null }) =>
    (!ws.hostId || ws.hostId === 'local') && !!ws.path && isHere(ws.path)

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
    const found = located.get(workspaceId) ?? (await locate(cli, workspaceId))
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
    const ws = await focused().catch(() => null)
    if (!ws || onThisComputer(ws) || located.has(ws.workspaceId) || now() < (lostUntil.get(ws.workspaceId) ?? 0)) return
    // Set before the lookup: the poll's own time limit can end it first, and the next tick must not start another.
    lostUntil.set(ws.workspaceId, now() + POLL_MS)
    await where(ws.workspaceId).catch(() => {})
  }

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
    return 'error' in got ? got : { epics: got.items, running: model.epics.filter(isRunning).map((e) => e.id), repo: got.repo }
  })

  /** Whether an issue or task run's session is open now. */
  const sessionLive = (id: string) => {
    const s = runs.get(id)
    return !!s?.kind && !!s.run.coordinator && s.run.coordinator in s.terminals
  }

  orca.panels.handle('issues.open', async (): Out<'issues.open'> => {
    const got = await openList((t, repo) => t.openIssues(repo))
    return 'error' in got ? got : { issues: got.items, running: model.runs.filter((r) => sessionLive(r.id)).map((r) => r.id), repo: got.repo }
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
    if (model.epics.some((e) => e.id === parsed.id && isRunning(e))) return { error: 'already_running', reason: `${parsed.id} already has an orchestrator.` }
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
    stored[parsed.id] = { startedAt: at, startedBy: 'start-epic', ...(mine?.removed ? { removed: mine.removed } : {}), ...(env ? { environment: env } : {}) }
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
    storedRuns[id] = { startedAt: at, startedBy: 'start', ...(mine?.removed ? { removed: mine.removed } : {}), ...(env ? { environment: env } : {}) }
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
    pendingTasks = [...pendingTasks, { text, at }]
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

  orca.panels.handle('session.open', async ({ kind, ticketId, epicId, runId, laneId }): Out<'session.open'> => {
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
    const lane = found?.run ? laneOf(found.run, found.ticket).worker : null
    const handleRun = kind === 'lane' ? found?.run : epicId ? runs.get(tm.parse(epicId)?.id ?? epicId) : null
    const handle = kind === 'lane' ? lane?.terminal : handleRun?.run.coordinator
    // shortcut: only a lane falls back to agent.resume; the orchestrator's pane key is not in the run, add it when the Mac run shows one.
    const paneKey = lane && found?.run?.dispatches[lane.dispatchId]?.paneKey
    return show(handleRun?.environment, handle, paneKey, kind === 'lane' ? 'This ticket has no lane session.' : 'This epic has no orchestrator session.')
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
