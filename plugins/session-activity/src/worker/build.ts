import { countEpic } from '../model/count'
import type { Epic, LaneState, Profile, PullRequest, Question, ReadError, StepState, Subtask, Ticket } from '../model/types'
import type { TrackerEpic, TrackerPr, TrackerSubtask, TrackerTicket } from './github'
import { isJiraKey, keyIn } from './jira'
import type { OrcaRunState, OrcaTask, OrcaWorker } from './orca'
import { agentNow, type SpaceAgent } from './spaces'

export const STUCK_MS = 30 * 60_000
export const MAX_RETRIES = 1

/**
 * The Stuck signal: when a lane's terminal last printed (`orca terminal list` lastOutputAt, ms).
 * shortcut: unproven against a real 30-min idle; the Mac step compares it with `agent.listSessions` updatedAt and switches here.
 */
export const lastActivity = (run: OrcaRunState, worker: OrcaWorker): number | null =>
  (worker.terminal && run.terminals[worker.terminal]) || null

/** `removed` is when the person removed the epic (ISO); a run created before it stays hidden. */
export type StoredEpic = { startedAt?: string; startedBy?: 'start-epic' | 'prompt'; removed?: string; environment?: string; workspace?: string }

/** `#12` anywhere, or a title that starts with `12:`; a bare number is a count or a version. */
const TICKET_IN_TITLE = /#(\d+)|^\s*(\d+):/
const PROFILE_LINE = /^profile:\s*(\S+)\s*·\s*(\S+)\s*·\s*(\S+)/m

export const plannedProfile = (spec: string): Profile | null => {
  const m = PROFILE_LINE.exec(spec)
  return m ? { agent: m[1], model: m[2], effort: m[3] } : null
}

export type LaneInput = {
  ticket: Pick<TrackerTicket, 'open' | 'canceled' | 'prs' | 'blockers'>
  task: Pick<OrcaTask, 'status'> | null
  /** Dispatches of the task so far; a failed task is Failed only once its retry is spent. */
  tries: number
  live: boolean
  needsYou: boolean
  idleMs: number | null
  unread?: boolean
}

/** The one lifecycle precedence: the first rule that holds wins. */
export function laneState({ ticket, task, tries, live, needsYou, idleMs, unread }: LaneInput): LaneState {
  if (ticket.canceled && !ticket.prs.some((p) => p.state === 'Merged')) return 'Canceled'
  // `prs` is newest first: a merged PR with a newer open one is a follow-up still in flight.
  if (!ticket.open || ticket.prs.find((p) => p.state !== 'Closed')?.state === 'Merged') return 'Merged'
  if (task?.status === 'failed' && tries > MAX_RETRIES) return 'Failed'
  if (needsYou) return 'Needs you'
  if (live && idleMs !== null && idleMs > STUCK_MS) return 'Stuck'
  const pr = ticket.prs.find((p) => p.state === 'Open' || p.state === 'Draft')
  if (pr?.state === 'Open') return reviewState(pr)
  if (live) return 'Running'
  if (pr) return 'PR open'
  // The lane reported done and its ticket is still open: someone has to look, so it is not Queued again.
  if (task?.status === 'completed') return 'In review'
  if (unread) return 'Unknown'
  return ticket.blockers.length ? 'Blocked' : 'Queued'
}

/** The fresh reviewer's verdict wins over GitHub's review decision; a PR with no checks counts as passing. */
export function reviewState(pr: TrackerPr): LaneState {
  const approved = pr.verdict ? pr.verdict.state === 'approved' : pr.review === 'Approved'
  const green = pr.checks.failing === 0 && !pr.checks.running
  if (approved && green) return 'Merge-ready'
  const inReview = pr.verdict ? pr.verdict.state !== 'approved' : pr.review === 'Changes requested'
  return inReview ? 'In review' : 'PR open'
}

/** The current try's asks, newest first: an earlier try's question was asked of a lane that is gone. */
export const currentAsks = (run: OrcaRunState, worker: OrcaWorker) =>
  run.asks.filter((a) => a.dispatchId === worker.dispatchId).sort((a, b) => b.at.localeCompare(a.at))

/**
 * How long after an approval's `created_at` (whole seconds) its lane's agent may still enter the wait it raised.
 * Terminal output is no signal here: a TUI at a permission prompt keeps `lastOutputAt` at the read time (docs/spike.md, Stuck).
 */
export const APPROVAL_SLACK_MS = 10_000

/** The lane's agent left the wait an approval raised: it works again, or it entered a later state. No agent record keeps the approval. */
const pastApproval = (run: OrcaRunState, worker: OrcaWorker, at: string): boolean => {
  const pane = run.dispatches[worker.dispatchId]?.paneKey
  const agent = pane ? run.agents?.[pane] : undefined
  if (!agent) return false
  // A missing `updatedAt` reads as 0, so a waiting agent with no entry time keeps the approval.
  return (agent.state !== 'waiting' && agent.state !== 'blocked') || (agent.updatedAt ?? 0) > Date.parse(at) + APPROVAL_SLACK_MS
}

export function questionOf(run: OrcaRunState, worker: OrcaWorker): Question | null {
  const mine = currentAsks(run, worker)
  // A live coordinator answers its lanes' questions; the owner is asked only once it is gone.
  const coordinatorLive = !!run.run.coordinator && run.run.coordinator in run.terminals
  if (!coordinatorLive && worker.attention.includes('input')) {
    const q = mine.find((a) => a.kind === 'question')
    if (q) return { text: q.text, askedAt: q.at, replySupported: run.run.coordinator !== null }
  }
  const seen = new Set<string>()
  for (const a of mine) {
    if (a.kind !== 'approval' || seen.has(a.approvalId)) continue
    seen.add(a.approvalId)
    if (a.open && worker.live && !pastApproval(run, worker, a.at)) return { text: a.text, askedAt: a.at, replySupported: false }
  }
  return null
}

/** A dispatch Orca's recovery abandoned because its terminal died (a crash) is no try. */
export const isTry = (w: OrcaWorker) => !w.attention.includes('interruption')

/** A ticket's top-level task in the run, by `#<n>` in its title, or a Jira ticket's key, one that starts with it first; its tries oldest first, the current try, and its first dispatch. */
export function laneOf(run: OrcaRunState, ticket: { id: string; number: number }): { task: OrcaTask | null; tries: OrcaWorker[]; worker: OrcaWorker | null; first: OrcaWorker | null } {
  const mine = isJiraKey(ticket.id) ? (title: string) => keyIn(ticket.id, title) : (title: string) => {
    const m = TICKET_IN_TITLE.exec(title)
    return Number(m?.[1] ?? m?.[2]) === ticket.number
  }
  // A child task (a review of the lane's diff) names the ticket too; it is the lane only when no top-level task is.
  const top = run.tasks.filter((x) => !x.parentId && mine(x.title))
  const task = top.find((x) => mine(x.title.trim().split(/\s+/)[0])) ?? top[0] ?? run.tasks.find((x) => mine(x.title)) ?? null
  const at = (w: OrcaWorker) => run.dispatches[w.dispatchId]?.dispatchedAt ?? ''
  const all = task ? run.workers.filter((w) => w.taskId === task.id).sort((a, b) => at(a).localeCompare(at(b))) : []
  const tries = all.filter(isTry)
  const worker = all.find((w) => w.dispatchId === task?.dispatchId) ?? tries.at(-1) ?? all.at(-1) ?? null
  return { task, tries, worker, first: all[0] ?? null }
}

/** An Orca task's status as a step of a to-do list. */
export const STEP_STATE: Record<string, StepState> = { pending: 'To do', ready: 'To do', dispatched: 'Doing', completed: 'Done', blocked: 'Blocked', failed: 'Failed' }

/** The task manager's end wins, then a task the run made for it, then a sign that work on it began. */
export function subtaskState(s: Pick<TrackerSubtask, 'open' | 'canceled' | 'doing'>, task: Pick<OrcaTask, 'status'> | null, working: boolean): Subtask['state'] {
  if (s.canceled) return 'Canceled'
  if (!s.open) return 'Done'
  const step = (task && STEP_STATE[task.status]) || 'To do'
  return step === 'To do' && (working || s.doing) ? 'Doing' : step
}

function buildSubtask(s: TrackerSubtask, run: OrcaRunState | null, work: Work | undefined): Subtask {
  const working = !!work?.agent && work.agent.state !== 'Idle'
  return { id: s.id, title: s.title, url: s.url, state: subtaskState(s, run && laneOf(run, s).task, working), pr: work?.pr ?? null, ...(s.status ? { status: s.status } : {}) }
}

function buildTicket(t: TrackerTicket, run: OrcaRunState | null, sessions: ReadonlySet<string>, now: number, works: ReadonlyMap<string, Work> | undefined, unread: boolean): Ticket {
  const work = works?.get(t.id)
  const { task, tries, worker, first } = run ? laneOf(run, t) : { task: null, tries: [], worker: null, first: null }
  const at = (w: OrcaWorker) => run?.dispatches[w.dispatchId]?.dispatchedAt ?? ''
  const dispatch = worker && run?.dispatches[worker.dispatchId]
  const agent = work?.agent ?? null
  const asks: Question | null =
    agent?.state === 'Needs you' ? { text: agent.message ?? 'The session is waiting for you.', askedAt: agent.since ?? new Date(now).toISOString(), replySupported: false } : null
  const question = (run && worker ? questionOf(run, worker) : null) ?? asks
  // The newest of the two when a later agent works beside the lane's silent terminal. The workspace's time counts every terminal there, a dev server's too.
  const beside = !!agent && agent.terminal !== worker?.terminal
  const own = run && worker ? lastActivity(run, worker) : null
  const lastOut = Math.max(own ?? 0, (beside || (agent && !own) ? work!.lastOutputAt : 0) ?? 0) || null
  // A lane is live while an agent works in its workspace, whichever task sent it there.
  const live = !!worker?.live || (!!agent && agent.state !== 'Idle')
  const planned = task ? plannedProfile(task.spec) : null
  const state = laneState({ unread, ticket: t, task, tries: tries.length, live, needsYou: !!question, idleMs: lastOut === null ? null : now - lastOut })
  const firstFailure = tries.length ? run?.dispatches[tries[0].dispatchId]?.failure ?? null : null
  // A single try failed when its task did, or when it stopped with a failure before reporting.
  const stoppedEarly = task?.status === 'dispatched' && !tries[0]?.live && !!firstFailure
  const firstFailed = tries.length > 1 || (tries.length === 1 && (task?.status === 'failed' || stoppedEarly))
  const firstError = !firstFailed ? null : tries.length === 1 && task?.status === 'failed' ? (task.result ?? firstFailure ?? 'Failed') : (firstFailure ?? 'Failed')
  return {
    id: t.id,
    number: t.number,
    title: t.title,
    url: t.url,
    state,
    profile: dispatch?.profile ?? planned,
    planned: !dispatch?.profile && !!planned,
    retry: {
      count: Math.max(0, tries.length - 1),
      max: MAX_RETRIES,
      firstProfile: tries.length > 1 ? (run?.dispatches[tries[0].dispatchId]?.profile ?? null) : null,
      firstError
    },
    prs: t.prs.map(({ number, url, state, checks, review }) => ({ number, url, state, checks, review })),
    verdict: t.prs.find((p) => p.state !== 'Closed')?.verdict ?? null,
    blockers: t.blockers,
    branch: t.prs[0]?.branch ?? null,
    startedAt: first ? at(first) || null : null,
    lastActivityAt: lastOut ? new Date(lastOut).toISOString() : null,
    error: state === 'Failed' ? task?.result || 'Failed' : null,
    hasSession: !!agent?.terminal || (!!worker && ((!!worker.terminal && worker.terminal in run!.terminals) || (!!dispatch?.paneKey && sessions.has(dispatch.paneKey)))),
    holdsLane: live,
    question,
    agent: agent && agentNow(agent),
    ...(t.status ? { status: t.status } : {}),
    ...(t.subtasks?.length ? { subtasks: t.subtasks.map((s) => buildSubtask(s, run, works?.get(s.id))) } : {})
  }
}

/** The agent in the workspaces of a ticket (its subtasks' included) or a subtask, when they last printed (ms), and their PR, which only a subtask reads. */
export type Work = { agent: SpaceAgent | null; lastOutputAt: number | null; pr?: PullRequest | null }

export type BuildInput = {
  tracker: TrackerEpic
  run: OrcaRunState | null
  stored: StoredEpic | undefined
  /** Pane keys with a stored agent session, which `session.open` can resume. */
  sessions: ReadonlySet<string>
  now: number
  cap: number
  lastReadAt: string | null
  readError: ReadError | null
  /** Orca did not say whether a run exists, so no run is no sign that nothing works. */
  unread?: boolean
  /** By ticket or subtask id. */
  work?: ReadonlyMap<string, Work>
}

/** Pure: one epic of the model from the task manager's read and the Orca run (null when no run exists yet). */
export function buildEpic({ tracker, run, stored, sessions, now, cap, lastReadAt, readError, work, unread = false }: BuildInput): Epic {
  const tickets = tracker.tickets.map((t) => buildTicket(t, run, sessions, now, work, unread))
  const counts = countEpic(tickets, cap)
  const hasOrchestrator = !!run?.run.coordinator && run.run.coordinator in run.terminals
  const mergeReady = tickets.filter((t) => t.state === 'Merge-ready')
  const failed = tickets.find((t) => t.state === 'Failed')
  const settled = counts.activeLanes === 0
  const end: Epic['end'] =
    counts.total > 0 && counts.merged === counts.total
      ? 'done'
      : settled && failed
        ? 'failed'
        : settled && counts.mergeReady > 0 && counts.merged + counts.mergeReady === counts.total
          ? 'merge-ready'
          : run && !hasOrchestrator
            ? 'stopped'
            : 'running'
  return {
    id: tracker.id,
    title: tracker.title,
    url: tracker.url,
    source: { kind: tracker.kind },
    counts,
    startedAt: stored?.startedAt ?? run?.run.createdAt ?? null,
    startedBy: stored?.startedBy ?? (run ? 'prompt' : null),
    hasOrchestrator,
    end,
    mergeReadyPrs: mergeReady.flatMap((t) => {
      const pr = t.prs.find((p) => p.state === 'Open')
      return pr ? [{ number: pr.number, url: pr.url, ticketId: t.id }] : []
    }),
    failed: failed ? { ticketId: failed.id } : null,
    lastReadAt,
    readError,
    tickets
  }
}
