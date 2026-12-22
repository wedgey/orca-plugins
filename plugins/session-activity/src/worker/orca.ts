import type { Profile } from '../model/types'
import { CliError, type Cli } from './cli'

export type OrcaRun = { id: string; objective: string; coordinator: string | null; createdAt: string }
export type OrcaTask = { id: string; title: string; spec: string; status: string; result: string | null; dispatchId: string | null; deps?: string[]; createdAt?: string | null; parentId?: string | null }
/** A terminal's pane (`tabId:leafId`, the key agent events use), worktree id, folder, branch and agent. */
export type OrcaPane = { paneKey: string | null; worktreeId: string | null; path: string | null; branch: string | null; agent: string | null }
/** `orca agent list`: an agent's state per pane, and its last message (what it asks while it waits). */
export type OrcaAgent = { state: string; message: string | null; updatedAt: number | null }
export type OrcaWorker = { dispatchId: string; taskId: string; live: boolean; attention: string[]; terminal: string | null }
/** From `worker-show`; read once while the dispatch is live and again after it stops, until it settles with its failure. */
export type OrcaDispatch = { profile: Profile | null; dispatchedAt: string | null; paneKey: string | null; failure: string | null }
export type OrcaAsk =
  | { kind: 'question'; id: string; dispatchId: string; text: string; at: string }
  | { kind: 'approval'; id: string; dispatchId: string; approvalId: string; open: boolean; text: string; at: string }
export type OrcaRunState = {
  run: OrcaRun
  /** The saved Orca environment that holds the run; null for this computer's Orca. */
  environment?: string | null
  tasks: OrcaTask[]
  workers: OrcaWorker[]
  dispatches: Record<string, OrcaDispatch>
  asks: OrcaAsk[]
  /** Terminal handle to its last output time (ms). */
  terminals: Record<string, number>
  /** Absent for an epic's run. */
  kind?: 'issue' | 'task'
  /** Terminal handle to its pane; read for issue and task runs. */
  panes?: Record<string, OrcaPane>
  /** Pane key to its agent: a session's wait for issue and task runs, a lane's approval wait for every run. */
  agents?: Record<string, OrcaAgent>
}

/** Orca's `YYYY-MM-DD HH:MM:SS` is UTC without a zone. */
export const isoOf = (s: string | null | undefined): string | null =>
  s ? new Date(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`).toISOString() : null

export async function orca(cli: Cli, args: string[]): Promise<any> {
  const out = (await cli('orca', [...args, '--json'])) as { ok?: boolean; result?: unknown; error?: { message?: string } }
  if (out?.ok === false) throw new CliError('failed', out.error?.message ?? `orca ${args.join(' ')} failed`)
  return out?.result
}

export type Location = { projectId: string | null; environment: string | null }
const PROBE_MS = 5_000

export const within = <T>(ms: number, p: Promise<T>): Promise<T> =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new CliError('failed', 'timed out')), ms).unref?.())])

/** The CLI's name for a workspace. A plugin gets `identity:<key>` for a host-scoped one; that is already a selector. */
export const selectorOf = (workspaceId: string): string => (workspaceId.startsWith('identity:') ? workspaceId : `id:${workspaceId}`)

/** Orca's project id of a workspace, such as `github:owner/repo`, and the saved environment whose Orca knows it (null for this computer's). */
export async function locate(cli: Cli, workspaceId: string, probeMs = PROBE_MS, skip: (environment: string) => boolean = () => false): Promise<Location> {
  const selector = selectorOf(workspaceId)
  const show = async (environment: string | null): Promise<Location> => {
    const { worktree } = await orca(cli, ['worktree', 'show', '--worktree', selector, ...(environment ? ['--environment', environment] : [])])
    return { projectId: worktree?.projectId ?? null, environment }
  }
  try {
    return await show(null)
  } catch (local) {
    // A workspace in an SSH devcontainer lives in that container's own Orca runtime, which the app reaches as a saved environment.
    const listed = await orca(cli, ['environment', 'list']).catch(() => null)
    const ids: string[] = (listed?.environments ?? []).map((e: { id: string }) => e.id).filter((id: string) => !skip(id))
    return Promise.any(ids.map((id) => within(probeMs, show(id)))).catch(() => {
      throw local
    })
  }
}

export type WorktreeLinks = {
  id: string | null
  path: string
  projectId: string | null
  issues: number[]
  jira: { key: string; url: string }[]
  runs: string[]
  parent: string | null
  run: string | null
  /** The Orca task that made it. */
  task: string | null
  /** What an `identity:` workspace id names: the identity key, the instance id and the address. */
  identity: string | null
  instanceId: string | null
  address: string | null
}

/**
 * Every live worktree: the GitHub issue numbers (`linkedIssue` or a `linkedItems` issue) and Jira issues it links, its id, folder and Orca project,
 * `runs`: the orchestration runs of the worktrees made from it (their `lineage`), whose lanes work its epic, and `parent` and `run`: its own lineage.
 */
export async function readLinks(cli: Cli): Promise<WorktreeLinks[]> {
  const { worktrees } = await orca(cli, ['worktree', 'list'])
  const runsOf = new Map<string, Set<string>>()
  for (const w of worktrees as any[]) {
    const run = w.lineage?.orchestrationRunId
    const parent = w.lineage?.parentWorktreeId ?? w.parentWorktreeId
    if (run && parent) runsOf.set(parent, new Set([...(runsOf.get(parent) ?? []), run]))
  }
  return (worktrees as any[])
    .filter((w) => !w.isArchived)
    .map((w) => {
      const items = ((w.linkedItems ?? []) as any[]).filter((i) => i?.provider === 'github' && i.type === 'issue').map((i) => i.number)
      // `linkedWorkItem` repeats a link without `identifier`; the key may then only be in the browse url.
      const jira = [...new Map(
        [...((w.linkedItems ?? []) as any[]), w.linkedWorkItem]
          .filter((i) => i?.provider === 'jira')
          .map((i) => ({ key: String(i.identifier ?? i.jiraIdentifier ?? /\/browse\/([^/?#]+)/.exec(i.url ?? '')?.[1] ?? '').toUpperCase(), url: i.url ?? '' }))
          .filter((j) => j.key)
          .map((j) => [j.key, j] as const)
      ).values()]
      return {
        id: w.id ?? null,
        path: w.path,
        projectId: w.projectId ?? null,
        issues: [...new Set([w.linkedIssue, ...items])].filter(Number.isInteger) as number[],
        jira,
        runs: [...(runsOf.get(w.id) ?? [])],
        parent: w.lineage?.parentWorktreeId ?? w.parentWorktreeId ?? null,
        run: w.lineage?.orchestrationRunId ?? null,
        task: w.lineage?.taskId ?? null,
        identity: w.identity?.key ?? null,
        instanceId: w.instanceId ?? w.identity?.instanceId ?? null,
        address: w.address?.worktree ?? null
      }
    })
}

export const links = (l: { issues: number[]; jira: unknown[] }) => l.issues.length > 0 || l.jira.length > 0

export async function readRuns(cli: Cli): Promise<OrcaRun[]> {
  const { runs } = await orca(cli, ['orchestration', 'run-list', '--full'])
  return (runs as any[]).map((r) => ({ id: r.id, objective: r.objective ?? '', coordinator: r.coordinator_handle ?? null, createdAt: isoOf(r.created_at)! }))
}

export async function readTerminalList(cli: Cli): Promise<{ last: Record<string, number>; panes: Record<string, OrcaPane> }> {
  const { terminals } = await orca(cli, ['terminal', 'list'])
  const list = terminals as any[]
  return {
    last: Object.fromEntries(list.map((t) => [t.handle, t.lastOutputAt ?? 0])),
    panes: Object.fromEntries(
      list.map((t) => [
        t.handle,
        { paneKey: t.tabId && t.leafId ? `${t.tabId}:${t.leafId}` : null, worktreeId: t.worktreeId ?? null, path: t.worktreePath ?? null, branch: t.branch?.replace(/^refs\/heads\//, '') ?? null, agent: t.agentIdentity ?? null }
      ])
    )
  }
}

export const readTerminals = async (cli: Cli): Promise<Record<string, number>> => (await readTerminalList(cli)).last

export async function readAgents(cli: Cli): Promise<Record<string, OrcaAgent>> {
  const { agents } = await orca(cli, ['agent', 'list'])
  return Object.fromEntries(
    (agents as any[]).filter((a) => a.paneKey).map((a) => [a.paneKey, { state: a.state ?? '', message: a.lastAssistantMessage ?? null, updatedAt: a.updatedAt ?? null }])
  )
}

const parseJson = (s: unknown): any => {
  try {
    return typeof s === 'string' ? JSON.parse(s) : s ?? {}
  } catch {
    return {}
  }
}

const LANE_MOVED_ON = new Set(['status', 'worker_done', 'question'])

/** The open asks of a run's inbox: a question with a reply in its thread is answered, and an approval is closed once its dispatch sends a later message. */
export function asksOf(messages: any[]): OrcaAsk[] {
  const answered = (q: any, dispatchId: string) =>
    messages.some((m) => m.id !== q.id && m.thread_id === (q.thread_id ?? q.id) && m.to_handle === `dispatch:${dispatchId}`)
  const movedOn = (dispatchId: string, at: string) =>
    messages.some((m) => LANE_MOVED_ON.has(m.type) && m.from_handle === `dispatch:${dispatchId}` && isoOf(m.created_at)! > at)
  return messages.flatMap((m): OrcaAsk[] => {
    const p = parseJson(m.payload)
    const at = isoOf(m.created_at)!
    if (m.type === 'question' && p.dispatchId) return answered(m, p.dispatchId) ? [] : [{ kind: 'question', id: m.id, dispatchId: p.dispatchId, text: p.question ?? m.body ?? '', at }]
    if (m.type === 'escalation' && p.approval?.approvalId) {
      const s = p.approval.summary ?? {}
      const text = [s.title, s.detail].filter(Boolean).join(' ')
      const open = p.approval.state === 'open' && !movedOn(p.dispatchId, at)
      return [{ kind: 'approval', id: m.id, dispatchId: p.dispatchId, approvalId: p.approval.approvalId, open, text, at }]
    }
    return []
  })
}

export function dispatchOf(show: any): OrcaDispatch {
  const e = show?.worker?.startOptions?.launch?.effective
  return {
    profile: e?.agent ? { agent: e.agent, model: e.model ?? null, effort: e.effort ?? null } : null,
    dispatchedAt: isoOf(show?.dispatch?.dispatchedAt),
    paneKey: show?.dispatch?.assigneePaneKey ?? null,
    failure: show?.dispatch?.lastFailure ?? show?.dispatch?.terminationReason ?? null
  }
}

const tasksOf = (t: any): OrcaTask[] =>
  (t.tasks as any[]).map((x) => ({
    id: x.id,
    title: x.task_title ?? '',
    spec: x.spec ?? '',
    status: x.status,
    result: x.result ?? null,
    dispatchId: x.dispatch_id ?? null,
    parentId: x.parent_id ?? x.parentId ?? null,
    deps: (() => {
      const d = parseJson(x.deps)
      return Array.isArray(d) ? d.map(String) : []
    })(),
    createdAt: isoOf(x.created_at)
  }))

export const readTasks = async (cli: Cli, runId: string): Promise<OrcaTask[]> => tasksOf(await orca(cli, ['orchestration', 'task-list', '--run', runId, '--full']))

/** One run's lanes. `cache` keeps each dispatch's `worker-show` across reads. */
export async function readRun(cli: Cli, run: OrcaRun, terminals: Record<string, number>, cache: Map<string, OrcaDispatch>): Promise<OrcaRunState> {
  const scope = ['--run', run.id]
  const [t, w, inbox] = await Promise.all([
    orca(cli, ['orchestration', 'task-list', ...scope, '--full']),
    orca(cli, ['orchestration', 'worker-list', ...scope]),
    orca(cli, ['orchestration', 'inbox', ...scope, '--full'])
  ])
  const workers: OrcaWorker[] = (w.workers as any[]).map((x) => ({
    dispatchId: x.dispatchId,
    taskId: x.taskId,
    live: x.liveness === 'live',
    attention: x.attention ?? [],
    terminal: x.terminal ?? null
  }))
  const keyOf = (x: OrcaWorker) => x.dispatchId + (x.live ? '' : ':final')
  const read = await Promise.all(
    workers.map(async (x) => {
      let d = cache.get(keyOf(x))
      if (!d) {
        const show = await orca(cli, ['orchestration', 'worker-show', '--dispatch', x.dispatchId, '--full'])
        d = dispatchOf(show)
        const status = show?.dispatch?.status
        // A stopped lane's dispatch can lag its worker; keep its read only once it has settled with its failure.
        if (x.live || (status !== 'dispatched' && (status !== 'failed' || d.failure))) cache.set(keyOf(x), d)
      }
      return [x.dispatchId, d] as const
    })
  )
  const dispatches: Record<string, OrcaDispatch> = Object.fromEntries(read)
  return {
    run,
    tasks: tasksOf(t),
    workers,
    dispatches,
    asks: asksOf(inbox.messages ?? []),
    terminals
  }
}
