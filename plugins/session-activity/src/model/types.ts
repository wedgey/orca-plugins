// The model the worker serves to the panel and the status bar. Every field is one a panel ticket reads.

export type LaneState =
  /** Its run was not read, so whether a lane works on it is not known. */
  | 'Unknown'
  | 'Queued'
  | 'Blocked'
  | 'Running'
  | 'Needs you'
  | 'PR open'
  | 'In review'
  | 'Merge-ready'
  | 'Merged'
  | 'Canceled'
  | 'Failed'
  | 'Stuck'

export type Profile = { agent: string; model: string | null; effort: string | null }

export type Checks = { done: number; total: number; failing: number; running: boolean }

export type PullRequest = {
  number: number
  url: string
  state: 'Draft' | 'Open' | 'Merged' | 'Closed'
  checks: Checks
  review: 'Approved' | 'Changes requested' | 'Review required' | null
}

/** The fresh reviewer's line on the PR (contract.md, "Reviewer verdict"). */
export type Verdict = { state: 'reviewing' | 'changes requested' | 'approved'; findings: number | null }

export type Question = { text: string; askedAt: string; replySupported: boolean }

/** What an agent does now, read from its workspace. It stands beside the ticket's state: a ticket can be In review while its agent works. */
export type AgentNow = {
  state: 'Working' | 'Needs you' | 'Idle'
  agent: string
  /** What the session works on: its Orca task, else the session's own name. */
  title: string | null
  /** What it does this moment, while it works. */
  step: string | null
  /** Its last words, while it waits for you. */
  message: string | null
  /** When it entered this state. */
  since: string | null
}

/** The focused workspace, or one made from it. */
export type Workspace = {
  id: string
  title: string
  name: string
  branch: string | null
  focused: boolean
  /** The ticket, run or epic that shows this work already; null draws the workspace's own card. */
  shownIn: string | null
  issue: { label: string; title: string | null; url: string | null } | null
  pr: PullRequest | null
  /** The agent that needs you, else one that works, else the last to stop; `agents` counts them all. */
  agent: AgentNow | null
  agents: number
  lastActivityAt: string | null
  /** The session's own to-do list: the tasks of an Orca run it made that names no epic, issue or task. Absent without one. */
  steps?: Step[]
  /** The session keeps no list and coordinates no run the panel shows, so it can be asked for one; `asked` once it was. */
  todo?: 'ask' | 'asked'
}

/** A child of a ticket: a GitHub sub-issue or a Jira subtask. The ticket's lane does it, so it has a step's states and no lane of its own. */
export type Subtask = {
  id: string
  title: string
  url: string
  state: StepState | 'Canceled'
  /** The Jira status name; absent for GitHub. */
  status?: string
  /** The PR of a workspace made for this subtask alone. */
  pr: PullRequest | null
}

export type Ticket = {
  /** `owner/repo#12`, or a Jira key (`SHOP-41`): unique across epics. Name it with `labelOf`. */
  id: string
  number: number
  title: string
  url: string
  state: LaneState
  /** `planned` is true while the profile comes from the plan and no lane has started on it. */
  profile: Profile | null
  planned: boolean
  /** `firstError` is why the first try failed, shown while the retry runs or waits. */
  retry: { count: number; max: number; firstProfile: Profile | null; firstError: string | null }
  /** Newest first. */
  prs: PullRequest[]
  verdict: Verdict | null
  /** Ids of the tickets that block this one and are still open. */
  blockers: string[]
  branch: string | null
  startedAt: string | null
  lastActivityAt: string | null
  error: string | null
  /** A lane session `session.open { kind: 'lane', ticketId }` can show. */
  hasSession: boolean
  /** A live lane holds one of the epic's slots under the cap, whatever its state. */
  holdsLane: boolean
  question: Question | null
  /** The agent in the ticket's workspace; null when none is open. */
  agent: AgentNow | null
  /** The Jira status name (`In Progress`); absent for GitHub. */
  status?: string
  /** Absent when it has none. */
  subtasks?: Subtask[]
}

/** From `countEpic`, the one place counts are made: the panel and the status bar both read these. */
export type Counts = {
  merged: number
  total: number
  mergeReady: number
  needsYou: number
  stuck: number
  failed: number
  activeLanes: number
  cap: number
}

export type EndState = 'running' | 'done' | 'merge-ready' | 'failed' | 'stopped'

export type ReadError = { source: 'github' | 'orca' | 'jira'; message: string }

export type Epic = {
  /** `owner/repo#11`, or a Jira key (`SHOP-40`) */
  id: string
  title: string
  url: string
  source: { kind: 'github' | 'jira' }
  counts: Counts
  startedAt: string | null
  startedBy: 'start-epic' | 'prompt' | null
  /** An orchestrator session `session.open { kind: 'orchestrator', epicId }` can show. */
  hasOrchestrator: boolean
  end: EndState
  mergeReadyPrs: { number: number; url: string; ticketId: string }[]
  failed: { ticketId: string } | null
  lastReadAt: string | null
  readError: ReadError | null
  tickets: Ticket[]
}

export type ActivityType =
  | 'Epic started'
  | 'Lane started'
  | 'Needs you'
  | 'PR opened'
  | 'Reviewer verdict'
  | 'Merged'
  | 'Canceled'
  | 'Failed after retry'

/** What the ticket showed when the event happened, so a later line still reads as it did then. Absent on older log entries. */
export type ActivityDetail = { verdict?: Verdict; pr?: { number: number; url: string }; retry?: { count: number; max: number } }

export type ActivityEvent = { type: ActivityType; epicId: string; ticketId: string | null; at: string; detail?: ActivityDetail }

export type RunState = 'Running' | 'Needs you' | 'PR open' | 'In review' | 'Merge-ready' | 'Merged' | 'Canceled' | 'Failed' | 'Stuck' | 'Stopped' | 'Done'

export type StepState = 'To do' | 'Doing' | 'Done' | 'Blocked' | 'Failed'

/** One Orca task of the run's own list, in creation order. */
export type Step = {
  id: string
  title: string
  state: StepState
  /** When the worker first saw it Doing; null when it was already Doing at first sight. */
  startedAt: string | null
  /** Titles of the steps it waits on that are not done. */
  waitsFor: string[]
  error: string | null
}

/** A task of the run that has its own lane session (the run split into separate PRs). */
export type RunLane = {
  /** The Orca task id. */
  id: string
  title: string
  state: LaneState
  profile: Profile | null
  prs: PullRequest[]
  lastActivityAt: string | null
  hasSession: boolean
  holdsLane: boolean
  question: Question | null
}

/** An issue or a task started on its own and worked by one session. */
export type Run = {
  /** `owner/repo#12` for an issue, `task:<orca run id>` for a task. */
  id: string
  kind: 'issue' | 'task'
  /** The issue number; null for a task. */
  number: number | null
  /** The issue title, or the task text. */
  title: string
  /** The issue link; null for a task. */
  url: string | null
  state: RunState
  steps: Step[]
  /** Newest first. */
  prs: PullRequest[]
  question: Question | null
  lanes: RunLane[]
  profile: Profile | null
  /** `storefront · wedgey/1171-coupon-rounding`: the session's folder name and branch. */
  workspace: string | null
  startedAt: string | null
  startedBy: 'start' | 'prompt' | null
  lastActivityAt: string | null
  lastReadAt: string | null
  readError: ReadError | null
  /** A session `session.open { kind: 'run', runId }` can show. */
  hasSession: boolean
  /** Failed: `<step> failed: <reason>`. */
  error: string | null
}

export type RunActivityType = 'Step started' | 'Step done' | 'Split into lanes' | 'Needs you' | 'Failed' | 'Stopped' | 'Canceled' | 'Done'

/** A run's line in the log; `step` is the step title, `lanes` the lane count of a split, `pr` the merged PR of a Done. */
export type RunActivityEvent = { type: RunActivityType; runId: string; at: string; step?: string; lanes?: number; pr?: { number: number; url: string } }

export const isRunEvent = (e: ActivityEvent | RunActivityEvent): e is RunActivityEvent => 'runId' in e

/** The one lane cap, shared by every epic and run: `inUse` counts their live lanes together. */
export type Lanes = { inUse: number; cap: number }

export type Model = { epics: Epic[]; runs: Run[]; workspaces: Workspace[]; workspacesError?: { lastReadAt: string | null } | null; lanes: Lanes; activity: (ActivityEvent | RunActivityEvent)[] }

export type StartError = 'invalid_epic' | 'invalid_issue' | 'invalid_task' | 'already_running' | 'no_workspace' | 'launch_failed' | 'rate_limited' | 'not_found'

export type RunStart = { kind: 'issue'; issueId: string; notes?: string } | { kind: 'task'; text: string; notes?: string }

declare module 'orca' {
  interface PluginRequests {
    'epics.get': { input: Record<string, never>; output: Model }
    'epics.refresh': { input: Record<string, never>; output: Model }
    'epics.open': {
      input: Record<string, never>
      output: { epics: { id: string; title: string; ticketCount: number }[]; running: string[]; repo?: string } | { error: string; reason: string }
    }
    'epic.start': { input: { epicId: string; notes?: string }; output: { started: true } | { error: StartError; reason: string } }
    'epic.remove': { input: { epicId: string }; output: { removed: true } }
    'issues.open': {
      input: Record<string, never>
      output: { issues: { id: string; title: string }[]; running: string[]; repo?: string } | { error: string; reason: string }
    }
    'run.start': { input: RunStart; output: { started: true } | { error: StartError; reason: string } }
    'run.remove': { input: { runId: string }; output: { removed: true } }
    /** A ticket's question, or a run's (`runId`; `laneId` for one of its lanes). */
    'reply.send': { input: { ticketId?: string; runId?: string; laneId?: string; text: string }; output: { sent: true } | { sent: false; reason: string } }
    'session.open': {
      /** `run` opens the run's session; `lane` with `runId` and `laneId` opens one of its lanes. */
      input: { kind: 'lane' | 'orchestrator' | 'run' | 'workspace'; workspaceId?: string; ticketId?: string; epicId?: string; runId?: string; laneId?: string }
      output: { opened: true } | { opened: false; reason: string }
    }
    /** Asks the workspace's session to keep its to-do list in Orca. */
    'steps.ask': { input: { workspaceId: string }; output: { sent: true } | { sent: false; reason: string } }
    /** Opens a web link in Orca's browser, beside the focused workspace. */
    'link.open': { input: { url: string }; output: { opened: true } | { opened: false; reason: string } }
    'settings.skill': { input: Record<string, never>; output: { skill: string | null } }
  }
  interface PluginPanelEvents {
    'epics.changed': Model
  }
}
