import { existsSync } from 'node:fs'
import type { PluginRequests } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import type { ActivityEvent, Epic, Model, ReadError } from '../model/types'
import { registerStartEpic } from './start-epic'
import { appendActivity, diffActivity, type Snapshot } from './activity'
import { buildEpic, currentAsks, laneOf, type StoredEpic } from './build'
import { CliError, type Cli } from './cli'
import { CONTRACT } from './contract-copy'
import { gitHub, type TaskManager, type TrackerEpic } from './github'
import { notifier } from './notifications'
import { locate, within, orca as orcaCli, readRun, readRuns, readTerminals, type Location, type OrcaDispatch, type OrcaRunState } from './orca'
import { statusBar } from './status-bar'

export const POLL_MS = 30_000
export const GITHUB_MS = 30_000
export const MAX_POLL_MS = 480_000
/** One runtime's whole read; an offline environment must not hold up the others for the CLI's 30 s timeout. */
const READ_MS = 15_000
const PROBE_MS = 5_000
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

export function start(orca: OrcaWorkerApi, { cli, now, tm = gitHub(cli), isHere = existsSync }: Deps): { stop(): void } {
  const iso = () => new Date(now()).toISOString()
  let stored: Record<string, StoredEpic> = {}
  let activity: ActivityEvent[] = []
  let snapshot: Snapshot = {}
  let sessions: Record<string, Session> = {}
  const runs = new Map<string, OrcaRunState>()
  /** Each runtime's read error; null keys this computer's Orca. */
  const orcaErrors = new Map<string | null, ReadError>()
  const trackers = new Map<string, { epic: TrackerEpic; at: string }>()
  const ghErrors = new Map<string, ReadError>()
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
  let model: Model = { epics: [], activity: [] }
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
    activity = await load('activity', activity)
    snapshot = await load('snapshot', snapshot)
    sessions = await load('sessions', sessions)
    environments = await load('environments', environments)
  })()

  const visible = (id: string) => {
    const { removed, startedAt } = stored[id] ?? {}
    // epic.remove drops startedAt, so a startedAt beside removed is a start made after it.
    return !removed || !!startedAt || (runs.get(id)?.run.createdAt ?? '') > removed
  }

  async function readOrca() {
    try {
      await within(2 * PROBE_MS, locateFocus()).catch(() => {})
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
      for (const [id, state] of newest) if (!(stored[id]?.removed && state.run.createdAt <= stored[id].removed!)) runs.set(id, state)
    } catch (e) {
      orcaErrors.set(null, { source: 'orca', message: message(e) })
    }
  }

  /** One Orca runtime's runs, each epic's newest, tagged with the runtime. */
  async function readRuntime(environment: string | null): Promise<Map<string, OrcaRunState>> {
    const c = cliFor(environment)
    const [all, terminals] = await Promise.all([readRuns(c), readTerminals(c)])
    const newest = new Map<string, (typeof all)[number]>()
    for (const r of all) {
      const id = r.objective.split(/\s+/).map((w) => tm.parse(w)?.id).find(Boolean)
      if (id && (!newest.has(id) || newest.get(id)!.createdAt < r.createdAt)) newest.set(id, r)
    }
    for (const [id, r] of newest) if (stored[id]?.removed && r.createdAt <= stored[id].removed!) newest.delete(id)
    const states = await Promise.all([...newest].map(async ([id, r]) => [id, { ...(await readRun(c, r, terminals, dispatchCache)), environment }] as const))
    return new Map(states)
  }

  async function readGitHub(ids: string[], all: boolean) {
    const t = now()
    // An epic with a read error waits for the back-off too, or a rate limit on the first read is retried on every event.
    if (!all && t < ghNext) ids = ids.filter((id) => !trackers.has(id) && !ghErrors.has(id))
    if (!ids.length) return
    let rateLimited = false
    await Promise.all(
      ids.map(async (id) => {
        try {
          const env = runs.get(id)?.environment ?? stored[id]?.environment
          trackers.set(id, { epic: await (env ? within(READ_MS, tmFor(env).epic(id)) : tm.epic(id)), at: iso() })
          ghErrors.delete(id)
        } catch (e) {
          rateLimited ||= e instanceof CliError && e.code === 'rate_limited'
          ghErrors.set(id, { source: 'github', message: message(e) })
        }
      })
    )
    if (all || t >= ghNext || rateLimited) {
      ghDelay = nextDelay(ghDelay, rateLimited)
      ghNext = t + ghDelay
    }
  }

  async function tick(forceGh: boolean) {
    try {
      await loaded
      await readOrca()
      const ids = [...new Set([...runs.keys(), ...Object.keys(stored)])].filter(visible)
      await readGitHub(ids, forceGh)
      const cap = await laneCap()
      const sessionKeys = new Set(Object.keys(sessions))
      const epics: Epic[] = ids.map((id) => {
        const read = trackers.get(id)
        const tracker = read?.epic ?? { id, title: id, url: tm.parse(id)?.url ?? '', kind: tm.kind, tickets: [] }
        return buildEpic({ tracker, run: runs.get(id) ?? null, stored: stored[id], sessions: sessionKeys, now: now(), cap, lastReadAt: read?.at ?? null, readError: ghErrors.get(id) ?? orcaErrors.get(runs.get(id)?.environment ?? null) ?? null })
      })
      epics.sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
      // Only epics read from the task manager feed the log: a placeholder has no tickets yet and would replay them all once read.
      const { events, next } = diffActivity(snapshot, epics.filter((e) => trackers.has(e.id)), iso())
      for (const id of Object.keys(next)) if (!visible(id)) delete next[id]
      if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
        snapshot = next
        await save('snapshot', snapshot)
      }
      if (events.length) {
        activity = appendActivity(activity, events)
        await save('activity', activity)
      }
      const shown = new Set(ids)
      model = { epics, activity: activity.filter((a) => shown.has(a.epicId) && a.at > (stored[a.epicId]?.removed ?? '')) }
      const json = JSON.stringify(model)
      if (json !== posted && !stopped) {
        posted = json
        orca.panels.post('epics.changed', model)
      }
      if (!stopped) void Promise.all([showStatusBar(model.epics), notify(model.epics)])
    } catch (e) {
      orca.log(`refresh: ${message(e)}`)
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

  /** The focused workspace's id, folder and host; throws a host error, answers null when none is focused. */
  const focused = async (): Promise<{ workspaceId: string; path: string | null; hostId?: string | null } | null> => {
    const ctx = await orca.host.call('workspace.readContext', {})
    if (!ctx?.workspaceId) return null
    const { workspaces } = await orca.host.call('workspace.list', {})
    const row =
      workspaces.find((w) => w.id === ctx.workspaceId) ??
      workspaces.find((w) => w.branch === ctx.branch && w.name === ctx.displayName)
    return { workspaceId: ctx.workspaceId, path: row?.path ?? ctx.workspaceId.split('::')[1] ?? null, hostId: row?.hostId }
  }

  // Orca leaves hostId null when a worktree row records no host, SSH ones included, so the folder decides.
  const onThisComputer = (ws: { path: string | null; hostId?: string | null }) =>
    (!ws.hostId || ws.hostId === 'local') && !!ws.path && isHere(ws.path)

  /** `owner/repo` of the workspace, or null when it is not a GitHub repo. A workspace on another computer has no folder here, so Orca names its repo. */
  const repoHere = async (ws: { workspaceId: string; path: string | null; hostId?: string | null }): Promise<string | null> => {
    if (!onThisComputer(ws)) {
      const { projectId } = await where(ws.workspaceId).catch((e) => {
        // The panel reads not_found as a missing gh; a missing orca is a plain failure.
        throw e instanceof CliError && e.code === 'not_found' ? new CliError('failed', e.message) : e
      })
      return projectId ? tm.repoOfProject(projectId) : null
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

  orca.panels.handle('epics.open', async (): Out<'epics.open'> => {
    try {
      const ws = await focused()
      if (!ws) return { error: 'no_workspace', reason: 'No workspace is focused.' }
      const repo = await repoHere(ws)
      if (!repo) return { error: 'no_workspace', reason: 'The focused workspace is not a GitHub repo.' }
      const env = onThisComputer(ws) ? null : (located.get(ws.workspaceId)?.environment ?? null)
      return { epics: await tmFor(env).openEpics(repo), running: model.epics.filter(isRunning).map((e) => e.id), repo }
    } catch (e) {
      return { error: e instanceof CliError ? e.code : 'failed', reason: message(e) }
    }
  })

  const starting = new Set<string>()
  orca.panels.handle('epic.start', async ({ epicId, notes }): Out<'epic.start'> => {
    const parsed = tm.parse(epicId)
    if (!parsed) return { error: 'invalid_epic', reason: `Not an epic link or id: ${epicId}` }
    if (starting.has(parsed.id)) return { error: 'already_running', reason: `${parsed.id} is starting.` }
    starting.add(parsed.id)
    try {
      return await startEpic(parsed, notes)
    } finally {
      starting.delete(parsed.id)
    }
  })

  async function startEpic(parsed: { id: string; url: string }, notes: string | undefined): Out<'epic.start'> {
    let ws: Awaited<ReturnType<typeof focused>> = null
    try {
      ws = await focused()
    } catch {}
    if (!ws) return { error: 'no_workspace', reason: 'Open a workspace of the epic’s repo first.' }
    let env: string | null = null
    if (!onThisComputer(ws)) {
      // Without its environment, the read would use this computer's gh and GitHub login.
      try {
        env = (await where(ws.workspaceId)).environment
      } catch (e) {
        return { error: 'no_workspace', reason: message(e) }
      }
    }
    let epic: TrackerEpic
    try {
      epic = await tmFor(env).epic(parsed.id)
    } catch (e) {
      return { error: e instanceof CliError && e.code === 'rate_limited' ? 'rate_limited' : 'invalid_epic', reason: message(e) }
    }
    if (!epic.tickets.length) return { error: 'invalid_epic', reason: `${parsed.id} has no sub-issues.` }
    if (model.epics.some((e) => e.id === parsed.id && isRunning(e))) return { error: 'already_running', reason: `${parsed.id} already has an orchestrator.` }
    const mine = stored[parsed.id]
    const run = runs.get(parsed.id)
    if (mine?.startedAt && now() - Date.parse(mine.startedAt) < START_GRACE_MS && !(run && run.run.createdAt >= mine.startedAt))
      return { error: 'already_running', reason: `${parsed.id} was started a moment ago.` }
    const repo = parsed.id.slice(0, parsed.id.lastIndexOf('#'))
    let here: string | null = null
    try {
      here = await repoHere(ws)
    } catch (e) {
      if (e instanceof CliError && e.code !== 'failed') return { error: e.code, reason: message(e) }
      if (!onThisComputer(ws)) return { error: 'no_workspace', reason: message(e) }
    }
    if (here?.toLowerCase() !== repo.toLowerCase()) return { error: 'no_workspace', reason: `The focused workspace is ${here ?? 'not a GitHub repo'}. Open a workspace of ${repo} first.` }
    const { workspaceId } = ws
    const skill = await orchestratorSkill()
    const at = iso()
    try {
      const prompt = promptFor(epic.url, { skill, cap: await laneCap(), notes })
      await orca.host.call('agent.launch', { workspaceId, agent: 'claude', prompt })
    } catch (e) {
      return { error: 'launch_failed', reason: message(e) }
    }
    trackers.set(parsed.id, { epic, at: iso() })
    ghErrors.delete(parsed.id)
    stored[parsed.id] = { startedAt: at, startedBy: 'start-epic', ...(mine?.removed ? { removed: mine.removed } : {}), ...(env ? { environment: env } : {}) }
    await save('epics', stored)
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

  orca.panels.handle('reply.send', async ({ ticketId, text }): Out<'reply.send'> => {
    if (!text?.trim()) return { sent: false, reason: 'The reply is empty.' }
    const found = ticketOf(ticketId)
    if (!found?.run || !found.ticket.question?.replySupported) return { sent: false, reason: 'This ticket has no question to answer.' }
    const { run, ticket } = found
    const worker = laneOf(run, ticket.number).worker
    const ask = worker ? currentAsks(run, worker).find((a) => a.kind === 'question') : undefined
    if (!ask || !run.run.coordinator) return { sent: false, reason: 'This ticket has no question to answer.' }
    try {
      await orcaCli(cliFor(run.environment), ['orchestration', 'reply', '--id', ask.id, '--body', text, '--from', run.run.coordinator])
    } catch (e) {
      return { sent: false, reason: message(e) }
    }
    void refresh()
    return { sent: true }
  })

  orca.panels.handle('session.open', async ({ kind, ticketId, epicId }): Out<'session.open'> => {
    const found = kind === 'lane' && ticketId ? ticketOf(ticketId) : null
    const lane = found?.run ? laneOf(found.run, found.ticket.number).worker : null
    const handleRun = kind === 'lane' ? found?.run : epicId ? runs.get(tm.parse(epicId)?.id ?? epicId) : null
    const handle = kind === 'lane' ? lane?.terminal : handleRun?.run.coordinator
    let reason = kind === 'lane' ? 'This ticket has no lane session.' : 'This epic has no orchestrator session.'
    if (handle) {
      try {
        await orcaCli(cliFor(handleRun?.environment), ['terminal', 'switch', '--terminal', handle])
        return { opened: true }
      } catch (e) {
        reason = message(e)
      }
    }
    // shortcut: only a lane falls back to agent.resume; the orchestrator's pane key is not in the run, add it when the Mac run shows one.
    const paneKey = lane && found?.run?.dispatches[lane.dispatchId]?.paneKey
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
