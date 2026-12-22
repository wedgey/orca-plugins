// Pure reads of one issue or task run for its card (canon §12–§12c): every line the card draws is a unit test here.
import type { KeyValueItem, Tone } from 'orca'
import { ATTENTION } from '../../model/run-order'
import type { Epic, PullRequest, Run, RunLane, RunState, Step } from '../../model/types'
import { ago, profileLine } from '../shell-derive'

export const title = (r: Run): string => (r.kind === 'issue' ? `#${r.number} ${r.title}` : r.title)
/** A lane is named by what it does: "#1171 · API change". */
/** The title of an open card, whose body writes the whole title. */
export const openTitle = (r: Pick<Run, 'kind' | 'number'>): string => (r.kind === 'issue' ? `#${r.number}` : 'Task')
export const laneName = (r: Pick<Run, 'kind' | 'number'>, l: Pick<RunLane, 'title'>): string => (r.kind === 'issue' ? `#${r.number} · ${l.title}` : l.title)
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const TONE: Record<RunState, Tone> = {
  Running: 'accent',
  'PR open': 'accent',
  'In review': 'accent',
  'Merge-ready': 'success',
  Merged: 'success',
  Done: 'success',
  Canceled: 'neutral',
  'Needs you': 'warning',
  Stuck: 'warning',
  Stopped: 'warning',
  Failed: 'danger'
}
/** A finished issue reads "Done" everywhere (canon §11b); its PR keeps "merged". */
export const badgeOf = (r: Run): { text: string; tone: Tone } => ({ text: r.state === 'Merged' ? 'Done' : r.state, tone: TONE[r.state] })

const finished = (r: Run) => r.state === 'Merged' || r.state === 'Done' || r.state === 'Canceled'
const merged = (r: Run): PullRequest | undefined => (finished(r) ? r.prs.find((p) => p.state === 'Merged') : undefined)

/** The Done card's line: "PR #1176" (a Link) and "merged · 12 min ago". */
export function outcomeOf(r: Run, now: number): { pr: PullRequest; text: string } | null {
  const pr = merged(r)
  if (!pr) return null
  return { pr, text: r.lastActivityAt ? `merged · ${ago(r.lastActivityAt, now)} ago` : 'merged' }
}

/** Line 2 of an open card, tied to the state (§12b): activity while it runs, the ask, or when it ended. */
export function ageLine(r: Run, now: number): string | null {
  if (r.state === 'Needs you') return r.question ? `asked ${ago(r.question.askedAt, now)} ago` : null
  if (r.state === 'Stuck' || merged(r) || !r.lastActivityAt) return null
  const at = `${ago(r.lastActivityAt, now)} ago`
  return ['Failed', 'Stopped', 'Done', 'Merged', 'Canceled'].includes(r.state) ? at : `active ${at}`
}

const left = (r: Run) => r.steps.filter((s) => s.state !== 'Done').length

/** The state Callout, line 2 of the card; null when the state needs no words. */
export function calloutOf(r: Run, now: number): { tone: Tone; text: string } | null {
  switch (r.state) {
    case 'Needs you':
      return { tone: 'warning', text: r.question?.text ?? 'The session is waiting for you.' }
    case 'Failed':
      return { tone: 'danger', text: r.error ?? 'The run failed.' }
    case 'Stuck':
      return { tone: 'warning', text: `No activity for ${r.lastActivityAt ? ago(r.lastActivityAt, now) : '30 min'}.` }
    case 'Stopped':
      return { tone: 'warning', text: `The session ended with ${plural(left(r), 'step')} left.` }
    default:
      return null
  }
}

/** A to-do list's count and bar; `word` is what it counts. Canceled items are no longer work. */
export function stepProgress(steps: readonly { state: Step['state'] | 'Canceled' }[], word = 'steps'): { label: string; value: number; bar: boolean } {
  const total = steps.filter((s) => s.state !== 'Canceled').length
  const done = steps.filter((s) => s.state === 'Done').length
  if (done === total) return { label: `All ${total} ${word} done`, value: 100, bar: false }
  return { label: `${done} of ${total} ${word} done`, value: Math.round((100 * done) / total), bar: true }
}

/** "Now: <Doing step>", else "Next: <first To do>". */
export function nextStep(steps: readonly Step[]): string | null {
  const doing = steps.find((s) => s.state === 'Doing')
  const next = steps.find((s) => s.state === 'To do')
  return doing ? `Now: ${doing.title}` : next ? `Next: ${next.title}` : null
}

/** "2 of 5 steps done" with a bar; "All 5 steps done" with none; null once the run has ended or has no steps. */
export function progressOf(r: Run): { label: string; value: number; bar: boolean } | null {
  if (!r.steps.length || finished(r) || r.state === 'Stopped') return null
  return stepProgress(r.steps)
}

const NOW_STATES: RunState[] = ['Running', 'PR open', 'In review', 'Merge-ready', 'Stuck']

/** "Now: <Doing step> · 4 min", "Next: <first To do>", or null. */
export function nowLine(r: Run, now: number): string | null {
  if (!NOW_STATES.includes(r.state)) return null
  const doing = r.steps.find((s) => s.state === 'Doing')
  const since = doing?.startedAt && r.state !== 'Stuck' ? ` · ${ago(doing.startedAt, now)}` : ''
  const line = nextStep(r.steps)
  return line && line + since
}

/** Started from Start, and its session has made no run yet: the card draws skeleton rows. */
export const isLoading = (r: Run): boolean => r.state === 'Running' && !r.hasSession && !r.steps.length

/** A step row's second line. A failed step's reason is in the Callout, so it is not repeated. */
export function stepNote(s: Step, now: number): string | null {
  if (s.state === 'Doing') return s.startedAt ? `Started ${ago(s.startedAt, now)} ago` : null
  if (s.state === 'Failed') return null
  return s.waitsFor.length ? `Waits for: ${s.waitsFor.join(', ')}` : null
}

export function detailsOf(r: Run, now: number): KeyValueItem[] {
  const session = profileLine(r.profile)
  const started = r.startedAt ? `${ago(r.startedAt, now)} ago${r.startedBy === 'start' ? ' by Start' : ''}` : null
  const items: (KeyValueItem | null)[] = [
    r.workspace ? { label: 'Workspace', value: r.workspace } : null,
    session ? { label: 'Session', value: session } : null,
    started ? { label: 'Started', value: started } : null
  ]
  return items.filter((i): i is KeyValueItem => i !== null)
}

export const removable = (r: Run): boolean => finished(r) || r.state === 'Failed' || r.state === 'Stopped'

/** A folded card's line 2: the outcome of a finished run, else its steps and lanes. */
export function foldedLine(r: Run, now: number): string | null {
  const outcome = outcomeOf(r, now)
  if (outcome) return `PR #${outcome.pr.number} ${outcome.text}`
  const parts = [r.steps.length && `${r.steps.length - left(r)} of ${r.steps.length} steps`, r.lanes.length && plural(r.lanes.length, 'lane')].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

/** Most attention first (§12b), finished runs last; within a state, the newest start first. */
export const sortRuns = (runs: readonly Run[]): Run[] =>
  [...runs].sort((a, b) => ATTENTION[a.state] - ATTENTION[b.state] || (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))

/** An epic's place in the same order: its worst ticket, or last once it has ended. */
function epicAttention(e: Epic): number {
  if (e.counts.needsYou) return ATTENTION['Needs you']
  if (e.counts.failed) return ATTENTION.Failed
  if (e.counts.stuck) return ATTENTION.Stuck
  return e.end === 'running' ? ATTENTION.Running : ATTENTION.Done
}

/** The fold rule (§12): the run that most needs attention opens, unless an epic needs it as much or more; `runs` is sorted. */
export function openRunId(runs: readonly Run[], epics: readonly Epic[]): string | null {
  const [first] = runs
  if (!first) return null
  const epic = Math.min(Infinity, ...epics.map(epicAttention))
  return ATTENTION[first.state] < epic ? first.id : null
}

/** The row under the shown runs: "+1 more run · Running". */
export const moreLine = (hidden: readonly Run[]): string => `+${plural(hidden.length, 'more run')} · ${badgeOf(hidden[0]).text}`

/**
 * A run card's stored fold: the person's choice, the state it was made in and, from this version, the question then open.
 * A bare boolean was saved before the state was kept; an object without `askedAt` before the question was.
 */
export type FoldChoice = boolean | { open: boolean; state: RunState; askedAt?: string | null }

/** The fold to draw: the stored choice, unless the run has since turned Failed or asks a question it did not ask then, which opens it; no choice follows `byRule`. */
export function foldOf(choice: FoldChoice | null | undefined, r: Run, byRule: boolean): boolean {
  if (choice === undefined || choice === null) return byRule
  const asks = r.state === 'Needs you' || r.state === 'Failed'
  if (typeof choice === 'boolean') return asks || choice
  if (r.state === 'Needs you' && 'askedAt' in choice) return r.question?.askedAt !== choice.askedAt || choice.open
  return asks && choice.state !== r.state ? true : choice.open
}

/** A failed read's line: "Data from 4 min ago"; null when the read is fine or never landed. */
export const staleLine = (r: Run, now: number): string | null => (r.readError && r.lastReadAt ? `Data from ${ago(r.lastReadAt, now)} ago` : null)
