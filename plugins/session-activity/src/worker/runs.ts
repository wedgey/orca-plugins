import type { LaneState, Question, ReadError, Run, RunActivityEvent, RunLane, RunState, Step, StepState } from '../model/types'
import { lastActivity, laneState, questionOf, reviewState, STEP_STATE, STUCK_MS, isTry } from './build'
import type { TrackerIssue, TrackerPr } from './github'
import type { OrcaRunState, OrcaTask } from './orca'

export const ISSUE_PREFIX = 'Issue: '
export const TASK_PREFIX = 'Task: '

/** `startedBy: 'start'` when the Start form launched it; `removed` as for epics. */
export type StoredRun = { startedAt?: string; startedBy?: 'start' | 'prompt'; removed?: string; environment?: string; workspace?: string }

/** The run an objective names by its prefix, checked before the epic parse; null when it has no run prefix. `id` is null for an issue link that does not parse. */
export function runOfObjective(
  objective: string,
  runId: string,
  parse: (s: string) => { id: string } | null
): { kind: 'issue' | 'task'; id: string | null; title: string } | null {
  const o = objective.trim()
  if (o.startsWith(ISSUE_PREFIX)) {
    const [link = '', ...rest] = o.slice(ISSUE_PREFIX.length).trim().split(/\s+/)
    return { kind: 'issue', id: parse(link)?.id ?? null, title: rest.join(' ') }
  }
  if (o.startsWith(TASK_PREFIX)) return { kind: 'task', id: `task:${runId}`, title: o.slice(TASK_PREFIX.length).trim() }
  return null
}

const inOrder = (tasks: readonly OrcaTask[]) => [...tasks].sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))

/** Orca tasks as a to-do list, in creation order. */
export function stepsOf(given: readonly OrcaTask[]): Step[] {
  const tasks = inOrder(given)
  const titles = new Map(tasks.map((t) => [t.id, t.title]))
  const done = new Set(tasks.filter((t) => t.status === 'completed').map((t) => t.id))
  return tasks.map((t) => {
    const state = STEP_STATE[t.status] ?? 'To do'
    // shortcut: Orca's task row has no start time, so a Doing step's start is when the worker first saw it Doing (withStepStarts); read it from Orca if a task gains one.
    return {
      id: t.id,
      title: t.title,
      state,
      startedAt: null,
      waitsFor: (t.deps ?? []).filter((d) => !done.has(d)).map((d) => titles.get(d) ?? d),
      error: state === 'Failed' ? t.result || 'Failed' : null
    }
  })
}

export type RunStateInput = {
  open: boolean
  /** The issue was closed as not planned or duplicate. */
  canceled?: boolean
  prs: Pick<TrackerPr, 'state' | 'checks' | 'review' | 'verdict'>[]
  steps: Pick<Step, 'state'>[]
  kind: 'issue' | 'task'
  /** False while a Start waits for the session to make its run. */
  hasRun: boolean
  live: boolean
  needsYou: boolean
  idleMs: number | null
}

/**
 * The run's precedence (canon §13, owner 2026-12-07): Needs you > Failed > Merged/Done > Stuck > Stopped > Merge-ready > In review > PR open > Running.
 * shortcut: "In review" is the ticket rule (`reviewState`: the reviewer's verdict or changes requested), not GitHub's "review requested"; switch if the owner wants the latter.
 */
export function runState({ open, canceled, prs, steps, kind, hasRun, live, needsYou, idleMs }: RunStateInput): RunState {
  if (needsYou) return 'Needs you'
  if (!live && steps.some((s) => s.state === 'Failed')) return 'Failed'
  // `prs` is newest first, as for tickets.
  const pr = prs.find((p) => p.state !== 'Closed')
  if (pr?.state === 'Merged') return 'Merged'
  if (!open) return canceled && !prs.some((p) => p.state === 'Merged') ? 'Canceled' : 'Done'
  if (live && idleMs !== null && idleMs > STUCK_MS) return 'Stuck'
  const gone = hasRun && !live
  const left = !steps.length || steps.some((s) => s.state !== 'Done')
  if (gone && left) return 'Stopped'
  if (gone && !pr && kind === 'task') return 'Done'
  if (pr?.state === 'Open') return reviewState(pr as TrackerPr) as RunState
  if (pr) return 'PR open'
  return gone ? 'Stopped' : 'Running'
}

function laneFor(run: OrcaRunState, task: OrcaTask, sessions: ReadonlySet<string>, now: number): RunLane {
  const at = (dispatchId: string) => run.dispatches[dispatchId]?.dispatchedAt ?? ''
  const tries = run.workers.filter((w) => w.taskId === task.id).sort((a, b) => at(a.dispatchId).localeCompare(at(b.dispatchId)))
  const worker = tries.find((w) => w.dispatchId === task.dispatchId) ?? tries.at(-1)!
  const dispatch = run.dispatches[worker.dispatchId]
  const question = questionOf(run, worker)
  const lastOut = lastActivity(run, worker)
  // shortcut: a run's lane has no PR read (its worktree's PR is not linked to the run); a completed lane shows Merge-ready. Read the lane worktree's PR when the panel needs it.
  const state: LaneState =
    task.status === 'completed'
      ? 'Merge-ready'
      : laneState({ ticket: { open: true, prs: [], blockers: [] }, task, tries: tries.filter(isTry).length, live: worker.live, needsYou: !!question, idleMs: lastOut === null ? null : now - lastOut })
  return {
    id: task.id,
    title: task.title,
    state,
    profile: dispatch?.profile ?? null,
    prs: [],
    lastActivityAt: lastOut ? new Date(lastOut).toISOString() : null,
    hasSession: (!!worker.terminal && worker.terminal in run.terminals) || (!!dispatch?.paneKey && sessions.has(dispatch.paneKey)),
    holdsLane: worker.live,
    question
  }
}

export type RunInput = {
  id: string
  kind: 'issue' | 'task'
  /** The title from the objective: the issue title until GitHub answers, or the task text. */
  title: string
  issue: TrackerIssue | null
  run: OrcaRunState | null
  stored: StoredRun | undefined
  sessions: ReadonlySet<string>
  now: number
  lastReadAt: string | null
  readError: ReadError | null
}

/** Pure: one issue or task run of the model from its Orca run (null until the session makes it) and, for an issue, GitHub's read. */
export function buildRun({ id, kind, title, issue, run, stored, sessions, now, lastReadAt, readError }: RunInput): Run {
  const handle = run?.run.coordinator ?? null
  const live = !!run && !!handle && handle in run.terminals
  const pane = handle ? run?.panes?.[handle] : undefined
  const agent = pane?.paneKey ? run?.agents?.[pane.paneKey] : undefined
  const tasks = inOrder(run?.tasks ?? [])
  const steps = stepsOf(tasks)
  // Tasks the session dispatched to their own workers are lanes; the session's own steps have no worker row.
  const lanes = run ? tasks.filter((t) => run.workers.some((w) => w.taskId === t.id)).map((t) => laneFor(run, t, sessions, now)) : []
  // shortcut: the session itself asks nothing through Orca, so a waiting or blocked agent on its pane is its question and the reply goes through Open session; a lane's ask is answered in the panel.
  const waiting = live && (agent?.state === 'waiting' || agent?.state === 'blocked')
  const question: Question | null = waiting
    ? { text: agent!.message?.trim() || 'The session is waiting for you.', askedAt: new Date(agent!.updatedAt ?? Date.parse(run!.run.createdAt)).toISOString(), replySupported: false }
    : (lanes.find((l) => l.question)?.question ?? null)
  const lastOut = (handle && run?.terminals[handle]) || null
  // shortcut: a task reads no PR (its worktree branch's PR is not looked up), so a task ends Done or Stopped, never Merged; look the branch up when a task opens PRs.
  const trackerPrs = issue?.prs ?? []
  const state = runState({ open: issue?.open ?? true, canceled: issue?.canceled, prs: trackerPrs, steps, kind, hasRun: !!run, live, needsYou: !!question, idleMs: lastOut === null ? null : now - lastOut })
  const failed = steps.find((s) => s.state === 'Failed')
  const folder = pane?.path?.split('/').filter(Boolean).at(-1)
  return {
    id,
    kind,
    number: issue?.number ?? (kind === 'issue' ? Number(id.slice(id.lastIndexOf('#') + 1)) : null),
    title: issue?.title || title || id,
    url: issue?.url ?? null,
    state,
    steps,
    prs: trackerPrs.map(({ number, url, state, checks, review }) => ({ number, url, state, checks, review })),
    question,
    lanes,
    // shortcut: Orca's terminal names the agent only, not its model or effort; add them when the run records the session's launch.
    profile: pane ? { agent: pane.agent ?? 'claude', model: null, effort: null } : null,
    workspace: folder ? [folder, pane?.branch].filter(Boolean).join(' · ') : null,
    startedAt: stored?.startedAt ?? run?.run.createdAt ?? null,
    startedBy: stored?.startedBy ?? (run ? 'prompt' : null),
    lastActivityAt: lastOut ? new Date(lastOut).toISOString() : null,
    lastReadAt,
    readError,
    hasSession: live || (!!pane?.paneKey && sessions.has(pane.paneKey)),
    error: state === 'Failed' && failed ? `${failed.title} failed: ${failed.error}` : null
  }
}

export { ATTENTION, shortName } from '../model/run-order'

/** What the last read saw per run, kept in storage so a reload does not replay the log. `since` is when a step entered its state. */
export type RunSnapshot = Record<string, { state: RunState; lanes: number; steps: Record<string, { state: StepState; since: string | null }> }>

/** Pure: the events between the last snapshot and these runs, newest first, and the next snapshot. A run seen for the first time logs nothing. */
export function diffRuns(prev: RunSnapshot, runs: readonly Run[], at: string): { events: RunActivityEvent[]; next: RunSnapshot } {
  const events: RunActivityEvent[] = []
  const next: RunSnapshot = {}
  for (const r of runs) {
    const before = prev[r.id]
    const add = (type: RunActivityEvent['type'], extra: Partial<RunActivityEvent> = {}) => events.push({ type, runId: r.id, at, ...extra })
    next[r.id] = {
      state: r.state,
      lanes: r.lanes.length,
      steps: Object.fromEntries(
        r.steps.map((s) => {
          const was = before?.steps[s.id]
          return [s.id, { state: s.state, since: was?.state === s.state ? was.since : before ? at : null }]
        })
      )
    }
    if (!before) continue
    for (const s of r.steps) {
      if (s.state === before.steps[s.id]?.state) continue
      if (s.state === 'Doing') add('Step started', { step: s.title })
      if (s.state === 'Done') add('Step done', { step: s.title })
    }
    if (r.lanes.length >= 2 && r.lanes.length > before.lanes) add('Split into lanes', { lanes: r.lanes.length })
    if (r.state !== before.state) {
      if (r.state === 'Needs you' || r.state === 'Failed' || r.state === 'Stopped' || r.state === 'Canceled') add(r.state)
      const merged = r.prs.find((p) => p.state === 'Merged')
      if (r.state === 'Merged' || r.state === 'Done') add('Done', merged ? { pr: { number: merged.number, url: merged.url } } : {})
    }
  }
  for (const id of Object.keys(prev)) if (!next[id]) next[id] = prev[id]
  return { events: events.reverse(), next }
}

/** A Doing step's start, from when the snapshot first saw it Doing. */
export const withStepStarts = (r: Run, snap: RunSnapshot[string] | undefined): Run => ({
  ...r,
  steps: r.steps.map((s) => (s.state === 'Doing' ? { ...s, startedAt: snap?.steps[s.id]?.since ?? null } : s))
})

const quoted = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/["\\`$]/g, '\\$&')

export const STEPS_LINE =
  'Track your steps as tasks in this Orca run: create one task per step with `orca orchestration task-create --run <run> --task-title "<step>" --spec "<what it covers>"`, set it `dispatched` when you start it and `completed` or `failed` when it ends.'

/** What the panel sends a session that keeps no list, when the person asks for one. */
export const ASK_STEPS = [
  'Keep a to-do list for this work in Orca, so that the Session Activity panel shows it.',
  `Create this session's Orca run once: \`orca orchestration run-create --objective "${TASK_PREFIX}<this work in a few words>" --json\`.`,
  STEPS_LINE,
  'Then go on with your work.'
].join('\n\n')

/** The session's first prompt for an issue or a task: the work, the run to create (its objective names the kind), the steps line, the PR link for an issue, the notes. */
export function runPromptFor(work: { kind: 'issue'; url: string; number: number; title: string } | { kind: 'task'; text: string }, notes?: string): string {
  const objective = work.kind === 'issue' ? `${ISSUE_PREFIX}${work.url} ${work.title}` : `${TASK_PREFIX}${work.text}`
  return [
    work.kind === 'issue' ? `Work on issue ${work.url}: ${work.title}. Open one PR for it.` : `Task: ${work.text.trim()}`,
    `First create this session's Orca run: \`orca orchestration run-create --objective "${quoted(objective)}" --json\`.`,
    STEPS_LINE,
    work.kind === 'issue' && `Link the PR with \`orca worktree set --worktree current --issue ${work.number} --pr <pr> --json\`.`,
    notes?.trim() && `Notes:\n${notes.trim()}`
  ]
    .filter(Boolean)
    .join('\n\n')
}
