// Pure reads of one ticket for the row: every line the row draws is a unit test here.
import type { KeyValueItem, Tone } from 'orca'
import type { Epic, PullRequest, Ticket } from '../../model/types'
import { stepProgress } from '../run-card/derive'
import { ago, numberOf, profileLine } from '../shell-derive'
import { agentLine } from '../work/derive'

/** "5 min ago", or "just now" under a minute. */
const agoOf = (from: string | null, now: number): string | null => {
  if (!from) return null
  return now - Date.parse(from) < 60_000 ? 'just now' : `${ago(from, now)} ago`
}

const retryText = (t: Ticket) => `Retry ${t.retry.count} of ${t.retry.max}`
const changes = (t: Ticket) => (t.verdict?.findings ? `Changes requested (${t.verdict.findings})` : 'Changes requested')
/** The PR the review is about: the newest Open or Draft one, as the worker's laneState picks it. */
const reviewPr = (t: Ticket) => t.prs.find((p) => p.state === 'Open' || p.state === 'Draft')
/** The reviewer's word: the verdict, else what the PR says. */
function reviewState(t: Ticket): 'reviewing' | 'approved' | 'changes requested' | null {
  if (t.verdict) return t.verdict.state
  if (!['In review', 'Merge-ready'].includes(t.state)) return null
  const review = reviewPr(t)?.review
  return review === 'Changes requested' ? 'changes requested' : review === 'Approved' ? 'approved' : null
}

/** A PR's checks as the board words them: "Checks running", "Checks 9/12" or "Checks 3/5 · 2 failing"; null when it has none. */
export function checksText(pr: PullRequest): string | null {
  const { done, total, failing, running } = pr.checks
  if (total === 0 && !running) return null
  if (failing > 0) return `Checks ${done}/${total} · ${failing} failing`
  return running ? 'Checks running' : `Checks ${done}/${total}`
}

/** The links row after "PR #n": state, checks, the failing checks in danger, the review. */
export function prSegments(pr: PullRequest): { text: string; tone?: Tone }[] {
  const { done, total, failing, running } = pr.checks
  const checks = total === 0 && !running ? null : running && failing === 0 ? 'Checks running' : `Checks ${done}/${total}`
  return [
    { text: pr.state },
    ...(checks ? [{ text: checks }] : []),
    ...(failing > 0 ? [{ text: `${failing} ${failing === 1 ? 'check' : 'checks'} failing`, tone: 'danger' as const }] : []),
    ...(pr.review ? [{ text: pr.review }] : [])
  ]
}

/** An open row drops line 2 only when each of its parts is exactly a fact the links row shows (checks, failing checks, the review). */
export function hiddenWhenOpen(t: Ticket, line: string | null): boolean {
  if (!line) return false
  const facts = new Set(t.prs.flatMap((pr) => prSegments(pr).filter((s) => s.text !== pr.state).map((s) => s.text)))
  return line.split(' · ').every((part) => facts.has(part))
}

/** What the agent does now, for a line that must say so beside the ticket's own state. */
const workingLine = (t: Ticket, now: number) => (t.agent?.state === 'Working' ? agentLine(t.agent, now, t.title) : null)

/** The Jira status and the state in one line; an open row says the agent's work in its body. */
export const openLine = (t: Ticket, now: number): string | null => [t.status, stateLine(t, now)].filter(Boolean).join(' · ') || null

/** The ticket's subtasks done of those not canceled; null when it has none left to count. */
export const subtaskProgress = (t: Ticket) => (t.subtasks?.some((s) => s.state !== 'Canceled') ? stepProgress(t.subtasks, 'subtasks') : null)

/** A closed ticket's subtasks say nothing more about it. */
const subtasksLine = (t: Ticket) => (t.state === 'Merged' || t.state === 'Canceled' ? null : subtaskProgress(t)?.label)

/** One line under a folded title: the agent's work, the state, then its subtasks. Null draws no description. */
export const foldedLine = (t: Ticket, now: number): string | null => [workingLine(t, now), openLine(t, now), subtasksLine(t)].filter(Boolean).join(' · ') || null

function stateLine(t: Ticket, now: number): string | null {
  const pr = reviewPr(t)
  switch (t.state) {
    case 'Unknown':
      return 'its run is not read yet'
    case 'Queued':
      return 'starts when a lane is free'
    case 'Blocked':
      return `Blocked by ${t.blockers.map((b) => `#${numberOf(b)}`).join(', ')}`
    case 'Running':
      if (t.agent?.state === 'Working') return t.retry.count > 0 ? retryText(t) : null
      if (t.retry.count > 0) return `${retryText(t)} · started ${agoOf(t.startedAt, now) ?? 'just now'}`
      return t.lastActivityAt ? `last activity ${agoOf(t.lastActivityAt, now)}` : null
    case 'Needs you':
      return `${t.question ? `asked ${agoOf(t.question.askedAt, now)} · ` : ''}keeps its lane while it waits`
    case 'PR open':
      if (!pr) return null
      return pr.checks.failing > 0 || !pr.checks.running ? checksText(pr) : `${checksText(pr)} · review starts after checks`
    case 'In review':
      if (!pr) return 'the lane finished · check its work'
      if (reviewState(t) === 'changes requested') return `Reviewer: ${changes(t)}`
      return ['Reviewer: reviewing', pr?.review].filter(Boolean).join(' · ')
    case 'Merge-ready':
      return 'Reviewer: Approved · ready to merge'
    case 'Merged':
      return t.lastActivityAt ? `merged ${agoOf(t.lastActivityAt, now)}` : null
    case 'Failed': {
      const failing = pr?.checks.failing ?? 0
      const parts = [t.retry.count > 0 && retryText(t), failing > 0 && `${failing} ${failing === 1 ? 'check' : 'checks'} failing`].filter(Boolean)
      return parts.length ? parts.join(' · ') : null
    }
    case 'Canceled':
      return null
    case 'Stuck':
      return t.lastActivityAt ? `No activity for ${ago(t.lastActivityAt, now)}` : null
  }
}

function laneValue(t: Ticket): string | null {
  switch (t.state) {
    case 'Running':
    case 'PR open':
      return 'Running'
    case 'Needs you':
      return 'Needs you · keeps its lane while it waits'
    case 'In review':
      if (!reviewPr(t)) return 'Finished'
      return t.verdict?.state === 'changes requested' && t.verdict.findings
        ? `Running · fixing ${t.verdict.findings} review comment${t.verdict.findings === 1 ? '' : 's'}`
        : 'Waiting for the reviewer'
    case 'Merge-ready':
      return 'Ready to merge'
    case 'Stuck':
      return 'Keeps its lane while it waits'
    default:
      return null
  }
}

function reviewerValue(t: Ticket): string | null {
  const state = reviewState(t)
  if (state) return { reviewing: 'reviewing', approved: 'Approved', 'changes requested': changes(t) }[state]
  return t.state === 'PR open' ? 'starts after checks' : t.state === 'In review' && reviewPr(t) ? 'reviewing' : null
}

/** The KeyValue rows in the board's order: Lane profile first, Branch last. */
export function detailItems(t: Ticket, epic: Epic, now: number): KeyValueItem[] {
  if (t.state === 'Blocked') return []
  const profile = profileLine(t.profile)
  const live = (t.state === 'Running' && t.retry.count === 0) || t.state === 'Stuck'
  const pr = reviewPr(t)
  const laneFirst = (pr?.checks.failing ?? 0) > 0 || reviewState(t) === 'changes requested'
  const lane = laneValue(t) ? { label: 'Lane', value: laneValue(t) } : null
  const reviewer = reviewerValue(t) ? { label: 'Reviewer', value: reviewerValue(t) } : null
  const retried = t.retry.count > 0 && (t.state === 'Running' || t.state === 'Failed')
  const items: (KeyValueItem | null)[] = [
    profile ? { label: 'Lane profile', value: t.planned ? `${profile} (planned)` : profile } : null,
    t.state === 'Queued' ? { label: 'Starts', value: `when a lane is free (cap ${epic.counts.cap})` } : null,
    ...(laneFirst ? [lane, reviewer] : [reviewer, lane]),
    live && t.startedAt ? { label: 'Started', value: agoOf(t.startedAt, now) } : null,
    live && t.lastActivityAt ? { label: 'Last activity', value: agoOf(t.lastActivityAt, now) } : null,
    t.state === 'Merged' && t.lastActivityAt ? { label: 'Merged', value: agoOf(t.lastActivityAt, now) } : null,
    retried ? { label: 'Retry', value: retryText(t) } : null,
    retried && t.retry.firstProfile ? { label: 'First try', value: profileLine(t.retry.firstProfile) ?? null } : null,
    t.branch ? { label: 'Branch', value: t.branch, code: true } : null
  ]
  return items.filter((i): i is KeyValueItem => i !== null)
}

/** `owner/repo#12` -> its issue page, for a blocker the epic does not list. */
export function issueUrl(id: string, epic: Epic): string {
  const known = epic.tickets.find((x) => x.id === id)
  if (known) return known.url
  return `https://github.com/${id.slice(0, id.lastIndexOf('#'))}/issues/${numberOf(id)}`
}
