// The model the worker serves to the panel and the status bar. Every field is one a panel ticket reads.

export type LaneState =
  | 'Queued'
  | 'Blocked'
  | 'Running'
  | 'Needs you'
  | 'PR open'
  | 'In review'
  | 'Merge-ready'
  | 'Merged'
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

export type Ticket = {
  /** `owner/repo#12`: unique across epics. */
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

export type ReadError = { source: 'github' | 'orca'; message: string }

export type Epic = {
  /** `owner/repo#11` */
  id: string
  title: string
  url: string
  source: { kind: 'github' }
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
  | 'Failed after retry'

/** What the ticket showed when the event happened, so a later line still reads as it did then. Absent on older log entries. */
export type ActivityDetail = { verdict?: Verdict; pr?: { number: number; url: string }; retry?: { count: number; max: number } }

export type ActivityEvent = { type: ActivityType; epicId: string; ticketId: string | null; at: string; detail?: ActivityDetail }

export type Model = { epics: Epic[]; activity: ActivityEvent[] }

export type StartError = 'invalid_epic' | 'already_running' | 'no_workspace' | 'launch_failed' | 'rate_limited' | 'not_found'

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
    'reply.send': { input: { ticketId: string; text: string }; output: { sent: true } | { sent: false; reason: string } }
    'session.open': {
      input: { kind: 'lane' | 'orchestrator'; ticketId?: string; epicId?: string }
      output: { opened: true } | { opened: false; reason: string }
    }
    'settings.skill': { input: Record<string, never>; output: { skill: string | null } }
  }
  interface PluginPanelEvents {
    'epics.changed': Model
  }
}
