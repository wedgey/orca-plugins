import { assert, test } from 'orca/testing'
import type { Epic, Run } from '../../model/types'
import * as f from '../../scenarios/run-fixtures'
import { epicA } from '../../scenarios/shell-fixtures'
import { ageLine, badgeOf, foldOf, laneName, staleLine, calloutOf, detailsOf, foldedLine, isLoading, moreLine, nowLine, openRunId, outcomeOf, progressOf, removable, sortRuns, stepNote, title } from './derive'

const now = Date.now()

test('the title is "#n title" for an issue and the text for a task; Merged reads Done', () => {
  assert.equal(title(f.issueRun()), '#1171 Coupon total rounds down at checkout')
  assert.equal(title(f.taskRun()), 'Update the README for release 0.3.5')
  assert.deepEqual(badgeOf(f.merged()), { text: 'Done', tone: 'success' })
  assert.deepEqual(badgeOf(f.taskStopped()), { text: 'Stopped', tone: 'warning' })
  assert.deepEqual(badgeOf(f.issueRun()), { text: 'PR open', tone: 'accent' })
  assert.equal(laneName(f.splitRun(), f.splitRun().lanes[0]), '#1171 · API change')
  assert.equal(laneName(f.taskRun(), { title: 'Docs' }), 'Docs')
})

test('the age slot follows the state (§12b, §12c.1)', () => {
  assert.equal(ageLine(f.issueRun(), now), 'active 1 min ago')
  assert.equal(ageLine(f.issueNeedsYou(), now), 'asked 2 min ago')
  assert.equal(ageLine(f.stuck(), now), null)
  assert.equal(ageLine(f.taskFailed(), now), '2 min ago')
  assert.equal(ageLine(f.taskDone(), now), '2 min ago', 'a done task with no PR keeps its time')
  assert.equal(ageLine(f.merged(), now), null, 'the outcome line carries the only time')
  assert.equal(ageLine(f.loadingRun(), now), null)
  assert.equal(ageLine({ ...f.issueNeedsYou(), question: null }, now), null)
})

test('the outcome of a merged run names its PR and when', () => {
  assert.deepEqual(outcomeOf(f.merged(), now), { pr: f.merged().prs[0], text: 'merged · 12 min ago' })
  assert.deepEqual(outcomeOf({ ...f.merged(), lastActivityAt: null }, now)?.text, 'merged')
  assert.equal(outcomeOf(f.taskDone(), now), null)
  assert.equal(outcomeOf(f.issueRun(), now), null)
})

test('the state Callout says it once', () => {
  assert.deepEqual(calloutOf(f.issueNeedsYou(), now), { tone: 'warning', text: 'Round the coupon total half up, or half even?' })
  assert.deepEqual(calloutOf(f.taskFailed(), now), { tone: 'danger', text: 'Run the e2e spec failed: Spec times out after 120 s.' })
  assert.deepEqual(calloutOf({ ...f.taskFailed(), error: null }, now), { tone: 'danger', text: 'The run failed.' })
  assert.deepEqual(calloutOf(f.stuck(), now), { tone: 'warning', text: 'No activity for 34 min.' })
  assert.deepEqual(calloutOf({ ...f.stuck(), lastActivityAt: null }, now), { tone: 'warning', text: 'No activity for 30 min.' })
  assert.deepEqual(calloutOf(f.taskStopped(), now), { tone: 'warning', text: 'The session ended with 2 steps left.' })
  assert.deepEqual(calloutOf({ ...f.taskStopped(), steps: f.taskStopped().steps.slice(0, 2) }, now)?.text, 'The session ended with 1 step left.')
  assert.equal(calloutOf(f.issueRun(), now), null)
  assert.equal(calloutOf(f.merged(), now), null)
})

test('progress: "N of M steps done" with a bar; all done reads once with no bar; none when ended or empty', () => {
  assert.deepEqual(progressOf(f.issueRun()), { label: '2 of 5 steps done', value: 40, bar: true })
  assert.deepEqual(progressOf(f.mergeReady()), { label: 'All 5 steps done', value: 100, bar: false })
  assert.deepEqual(progressOf(f.taskFailed()), { label: '2 of 4 steps done', value: 50, bar: true })
  assert.equal(progressOf(f.merged()), null)
  assert.equal(progressOf(f.taskStopped()), null)
  assert.equal(progressOf(f.noSteps()), null)
})

test('the Now slot: the Doing step with its time, Next, or nothing', () => {
  assert.equal(nowLine(f.issueRun(), now), 'Now: Fix rounding in cart totals · 4 min')
  assert.equal(nowLine(f.stuck(), now), 'Now: Fix rounding in cart totals', 'stuck has no duration')
  const next = f.issueRun({ steps: f.issueSteps().map((s) => (s.state === 'Doing' ? { ...s, state: 'Done' as const } : s)) })
  assert.equal(nowLine(next, now), 'Next: Mark the PR ready for review')
  assert.equal(nowLine(f.issueRun({ steps: [{ ...f.issueSteps()[2], startedAt: null }] }), now), 'Now: Fix rounding in cart totals')
  assert.equal(nowLine(f.mergeReady(), now), null, 'all done reads as the progress line')
  assert.equal(nowLine(f.issueNeedsYou(), now), null, 'needs you folds to progress only')
  assert.equal(nowLine(f.taskFailed(), now), null)
  assert.equal(nowLine(f.issueRun({ steps: [{ ...f.issueSteps()[4] }] }), now), null, 'only a blocked step')
})

test('loading is a run with no session and no steps yet; no-steps is a live session that reports none', () => {
  assert.equal(isLoading(f.loadingRun()), true)
  assert.equal(isLoading(f.noSteps()), false)
  assert.equal(isLoading(f.issueRun()), false)
})

test('step notes: Started for Doing, Waits for for a blocked step, nothing for Failed', () => {
  const [, , doing, , blocked] = f.issueSteps()
  assert.equal(stepNote(doing, now), 'Started 4 min ago')
  assert.equal(stepNote({ ...doing, startedAt: null }, now), null)
  assert.equal(stepNote(blocked, now), 'Waits for: Mark the PR ready for review')
  assert.equal(stepNote(f.taskFailed().steps[2], now), null)
})

test('details: Workspace, Session, Started by', () => {
  assert.deepEqual(detailsOf(f.issueRun(), now).map((i) => `${i.label}: ${i.value}`), [
    'Workspace: storefront · wedgey/1171-coupon-rounding',
    'Session: Claude Code · Opus 5.5 · high',
    'Started: 22 min ago by Start'
  ])
  assert.deepEqual(detailsOf(f.issueRun({ workspace: null, profile: null, startedBy: 'prompt' }), now).map((i) => i.value), ['22 min ago'])
  assert.deepEqual(detailsOf(f.issueRun({ workspace: null, profile: null, startedAt: null }), now), [])
})

test('Remove from panel on Done, Failed and Stopped only', () => {
  assert.deepEqual([f.merged(), f.taskDone(), f.taskFailed(), f.taskStopped(), f.issueRun(), f.stuck(), f.issueNeedsYou()].map(removable), [true, true, true, true, false, false, false])
})

test('folded line 2: steps and lanes, or the outcome', () => {
  assert.equal(foldedLine(f.issueRun(), now), '2 of 5 steps')
  assert.equal(foldedLine(f.splitRun(), now), '2 of 5 steps · 2 lanes')
  assert.equal(foldedLine(f.issueRun({ steps: [], lanes: [f.splitRun().lanes[0]] }), now), '1 lane')
  assert.equal(foldedLine(f.merged(), now), 'PR #1176 merged · 12 min ago')
  assert.equal(foldedLine(f.taskDone(), now), '2 of 2 steps')
  assert.equal(foldedLine(f.loadingRun(), now), null)
})

test('runs sort by attention, finished last, then newest start first', () => {
  const runs = [f.merged(), f.taskRun(), f.taskOther(), f.taskFailed(), f.issueNeedsYou(), f.stuck()]
  assert.deepEqual(sortRuns(runs).map((r) => `${r.state} ${r.id}`), [
    'Needs you wedgey/storefront#1171',
    'Failed task:run_readme',
    'Stuck wedgey/storefront#1171',
    'Running task:run_footer',
    'Running task:run_readme',
    'Merged wedgey/storefront#1171'
  ])
})

const quiet = (e: Epic): Epic => ({ ...e, counts: { ...e.counts, needsYou: 0, failed: 0, stuck: 0 } })

test('the fold rule opens the run that most needs attention, unless an epic needs it more', () => {
  assert.equal(openRunId([f.taskRun()], []), 'task:run_readme', 'one run opens')
  assert.equal(openRunId([f.taskDone()], []), 'task:run_readme', 'even a done one')
  assert.equal(openRunId(sortRuns([f.taskRun(), f.taskFailed()]), []), 'task:run_readme')
  assert.equal(openRunId([f.issueRun(), f.taskRun()], [quiet(epicA())]), null, 'a running epic ties with running runs, so all fold')
  assert.equal(openRunId([f.stuck()], [quiet(epicA())]), f.stuck().id, 'a stuck run beats a running epic')
  assert.equal(openRunId([f.taskFailed()], [epicA()]), null, 'an epic that needs you beats a failed run')
  assert.equal(openRunId([f.issueNeedsYou()], [{ ...epicA(), counts: { ...epicA().counts, needsYou: 0 } }]), f.issueNeedsYou().id, 'needs you beats a failed ticket')
  assert.equal(openRunId([f.taskRun()], [{ ...quiet(epicA()), end: 'done' }]), 'task:run_readme', 'a finished epic ranks last')
  assert.equal(openRunId([], []), null)
})

test('"+N more run" names the count and the first hidden state', () => {
  const hidden: Run[] = [f.taskRun()]
  assert.equal(moreLine(hidden), '+1 more run · Running')
  assert.equal(moreLine([f.merged(), f.taskRun()]), '+2 more runs · Done')
})

test('a stored fold holds until the run turns Needs you or Failed after it', () => {
  assert.equal(foldOf(undefined, f.taskRun(), true), true, 'no choice: the fold rule')
  assert.equal(foldOf({ open: false, state: 'Running' }, f.taskRun(), true), false, 'the choice holds while the state is the same')
  assert.equal(foldOf({ open: false, state: 'Running' }, f.taskNeedsYou(), false), true, 'turned Needs you: it opens')
  assert.equal(foldOf({ open: false, state: 'Running' }, f.taskFailed(), false), true, 'turned Failed: it opens')
  assert.equal(foldOf({ open: false, state: 'Needs you' }, f.taskNeedsYou(), true), false, 'folded while it needs you: stays folded')
  assert.equal(foldOf({ open: true, state: 'Running' }, f.taskStopped(), false), true, 'any other change keeps the choice')
  assert.equal(foldOf(false, f.taskRun(), true), false, 'a choice saved before states keeps its value')
  assert.equal(foldOf(false, f.taskNeedsYou(), false), true, '…unless the run needs you')
  assert.equal(foldOf(null, f.taskRun(), true), true, 'a null entry is no choice')
  const asked = f.taskNeedsYou().question!.askedAt
  const folded = { open: false, state: 'Needs you' as const, askedAt: asked }
  assert.equal(foldOf(folded, f.taskNeedsYou(), false), false, 'folded on this question: stays folded')
  const again = { ...f.taskNeedsYou(), question: { ...f.taskNeedsYou().question!, askedAt: f.minsAgo(0) } }
  assert.equal(foldOf(folded, again, false), true, 'a new question after Running opens it')
  assert.equal(foldOf({ open: false, state: 'Running', askedAt: null }, f.taskRun(), true), false, 'askedAt only matters while it needs you')
})

test('a failed read reads "Data from N min ago"', () => {
  assert.equal(staleLine(f.staleRead(), now), 'Data from 4 min ago')
  assert.equal(staleLine(f.issueRun(), now), null)
  assert.equal(staleLine({ ...f.staleRead(), lastReadAt: null }, now), null)
})

test('a canceled issue run: a grey Canceled badge, ended like Done but no outcome, removable, sorted last', () => {
  const c = f.canceledRun()
  assert.deepEqual(badgeOf(c), { text: 'Canceled', tone: 'neutral' })
  assert.equal(outcomeOf(c, now), null)
  assert.equal(progressOf(c), null)
  assert.equal(nowLine(c, now), null)
  assert.equal(calloutOf(c, now), null)
  assert.equal(removable(c), true)
  assert.equal(ageLine(c, now), '5 min ago')
  assert.deepEqual(sortRuns([c, f.issueRun()]).map((r) => r.state), ['PR open', 'Canceled'])
})
