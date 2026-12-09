import type { OrcaWorkerApi } from 'orca/worker'
import { labelOf } from '../model/label'
import type { Epic, Run, RunState } from '../model/types'
import { hash } from './notifications'
import { ATTENTION, shortName } from './runs'

export type StatusBarItem = { visible: false } | { visible: true; text: string; tone: 'accent' | 'warning' | 'danger' | 'success'; tooltip: string }

const sum = (epics: readonly Epic[], f: (e: Epic) => number) => epics.reduce((n, e) => n + f(e), 0)
const needsYou = (e: Epic) => e.counts.needsYou + e.counts.stuck

function tooltipLine(e: Epic, several: boolean): string {
  const needs = needsYou(e)
  const named = several && needs === 1 ? e.tickets.find((t) => t.state === 'Needs you' || t.state === 'Stuck') : undefined
  const parts = [
    `${e.counts.activeLanes} of ${e.counts.cap} lanes active`,
    needs && (named ? `${labelOf(named.id)} needs you` : `${needs} needs you`),
    e.counts.failed && `${e.counts.failed} failed`
  ]
  return `Epic ${hash(e)}: ${parts.filter(Boolean).join(', ')}`
}

/** The host refuses a tooltip over 256 characters, which freezes the whole item, so lines past the cap become "+N more". */
function tooltipFor(lines: string[]): string {
  const fit = (n: number) => [...lines.slice(0, n), ...(n < lines.length ? [`+${lines.length - n} more`] : [])].join('\n')
  let n = lines.length
  while (n > 0 && fit(n).length > 256) n--
  return fit(n)
}

type Tone = 'accent' | 'warning' | 'danger' | 'success'
/** A Canceled run is finished but not done; the bar has no word for it, so it is left out. */
type Shown = Run & { state: Exclude<RunState, 'Canceled'> }
const isDone = (r: Run) => r.state === 'Merged' || r.state === 'Done'
const runNeeds = (r: Run) => r.state === 'Needs you' || r.state === 'Stuck'
const stepsDone = (r: Run) => `${r.steps.filter((s) => s.state === 'Done').length}/${r.steps.length} steps`

/** A run's status words (canon §11, §11b, §12); Running, PR open and In review show the steps in the status bar. */
const WORD: Record<Shown['state'], [Tone, string]> = {
  'Needs you': ['warning', 'needs you'],
  Stuck: ['warning', 'needs you'],
  Failed: ['danger', 'failed'],
  Stopped: ['warning', 'stopped'],
  'Merge-ready': ['success', 'ready to merge'],
  Merged: ['success', 'done'],
  Done: ['success', 'done'],
  'PR open': ['accent', 'PR open'],
  'In review': ['accent', 'in review'],
  Running: ['accent', 'running']
}

function runStatus(r: Shown): [Tone, string] {
  const [tone, word] = WORD[r.state]
  return tone === 'accent' && r.steps.length ? [tone, stepsDone(r)] : [tone, word]
}

/** A tooltip line that leads with what needs the owner: `Issue #1171: PR open, 2/5 steps`. */
function runLine(r: Shown): string {
  const name = r.kind === 'issue' ? `Issue ${shortName(r)}` : shortName(r)
  return `${name}: ${[r.state !== 'Running' && WORD[r.state][1], r.steps.length && !isDone(r) && stepsDone(r)].filter(Boolean).join(', ') || 'running'}`
}

/** An epic's tooltip line beside runs: attention first, then progress (canon §12). */
function epicLine(e: Epic): string {
  const attention = [needsYou(e) && `${needsYou(e)} needs you`, e.counts.failed && `${e.counts.failed} failed`].filter(Boolean).join(', ')
  return `Epic ${hash(e)}: ${[attention, `${e.counts.merged} of ${e.counts.total} merged`].filter(Boolean).join(' · ')}`
}

const epicRank = (e: Epic) => (e.counts.failed ? ATTENTION.Failed : needsYou(e) ? ATTENTION['Needs you'] : e.end === 'done' ? ATTENTION.Done : ATTENTION.Running)

/** Epics and runs together: one run alone names itself, several read `2 runs · 1 needs you · 1 failed`. */
function withRuns(epics: readonly Epic[], runs: readonly Shown[]): StatusBarItem {
  const lines = [...epics.map((e) => ({ rank: epicRank(e), line: epicLine(e) })), ...runs.map((r) => ({ rank: ATTENTION[r.state], line: runLine(r) }))]
    .sort((a, b) => a.rank - b.rank)
    .map((l) => l.line)
  if (!epics.length && runs.length === 1) {
    const [tone, words] = runStatus(runs[0])
    return { visible: true, text: `${shortName(runs[0])} · ${words}`, tone, tooltip: tooltipFor(lines) }
  }
  const needs = sum(epics, needsYou) + runs.filter(runNeeds).length
  const failed = sum(epics, (e) => e.counts.failed) + runs.filter((r) => r.state === 'Failed').length
  const allDone = epics.every((e) => e.end === 'done') && runs.every(isDone)
  const tone: Tone = failed ? 'danger' : needs ? 'warning' : allDone ? 'success' : 'accent'
  const text = [`${epics.length + runs.length} runs`, needs && `${needs} needs you`, failed && `${failed} failed`].filter(Boolean).join(' · ')
  return { visible: true, text, tone, tooltip: tooltipFor(lines) }
}

/** The one status-bar item: the worst state wins (failed, needs you, merging, done). Counts come from `epic.counts`, never recounted. Epics alone keep their own wording. */
export function statusBarFor(epics: readonly Epic[], all: readonly Run[] = []): StatusBarItem {
  const runs = all.filter((r): r is Shown => r.state !== 'Canceled')
  if (runs.length) return withRuns(epics, runs)
  if (!epics.length) return { visible: false }
  const several = epics.length > 1
  const failed = sum(epics, (e) => e.counts.failed)
  const needs = sum(epics, needsYou)
  const merged = sum(epics, (e) => e.counts.merged)
  const total = sum(epics, (e) => e.counts.total)
  const progress = merged === total && total > 0 ? `all ${total} merged` : `${merged} of ${total} merged`
  const [tone, state] = failed
    ? (['danger', `${failed} failed`] as const)
    : needs
      ? (['warning', several ? `${needs} needs you` : `${needs} needs you · ${progress}`] as const)
      : ([merged === total && total > 0 ? 'success' : 'accent', progress] as const)
  return {
    visible: true,
    text: `${several ? `${epics.length} epics` : hash(epics[0])} · ${state}`,
    tone,
    tooltip: tooltipFor(epics.map((e) => tooltipLine(e, several)))
  }
}

/** Pushes the item on every poll: an update lasts only until Orca restarts. A refused call is logged, never thrown into the poll. */
export function statusBar(orca: OrcaWorkerApi): (epics: readonly Epic[], runs?: readonly Run[]) => Promise<void> {
  return async (epics, runs = []) => {
    const item = statusBarFor(epics, runs)
    try {
      await orca.host.call('statusBar.update', { id: 'session-activity', icon: 'layers', ...item })
    } catch (e) {
      orca.log(`statusBar: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}
