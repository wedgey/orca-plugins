// Issue and task runs from canon §10–§12 for the run-card scenarios and tests. Times are relative to load.
import type { PullRequest, Run, RunActivityEvent, RunLane, Step } from '../model/types'

const T0 = Date.now()
export const minsAgo = (m: number) => new Date(T0 - m * 60_000).toISOString()

const repo = 'wedgey/storefront'
const step = (title: string, state: Step['state'], extra: Partial<Step> = {}): Step => ({
  id: `task_${title.toLowerCase().replace(/\W+/g, '_')}`, title, state, startedAt: null, waitsFor: [], error: null, ...extra
})
export const pr = (number: number, state: PullRequest['state'], checks: Partial<PullRequest['checks']> = {}, review: PullRequest['review'] = null): PullRequest => ({
  number, url: `https://github.com/${repo}/pull/${number}`, state, checks: { done: 0, total: 0, failing: 0, running: true, ...checks }, review
})

export const issueSteps = (): Step[] => [
  step('Reproduce the rounding bug', 'Done'),
  step('Write a failing test', 'Done'),
  step('Fix rounding in cart totals', 'Doing', { startedAt: minsAgo(4) }),
  step('Mark the PR ready for review', 'To do'),
  step('Get a fresh review', 'Blocked', { waitsFor: ['Mark the PR ready for review'] })
]

/** #1171, PR open, 2 of 5 steps done. */
export const issueRun = (extra: Partial<Run> = {}): Run => ({
  id: `${repo}#1171`,
  kind: 'issue',
  number: 1171,
  title: 'Coupon total rounds down at checkout',
  url: `https://github.com/${repo}/issues/1171`,
  state: 'PR open',
  steps: issueSteps(),
  prs: [pr(1176, 'Draft')],
  question: null,
  lanes: [],
  profile: { agent: 'claude', model: 'opus 5.5', effort: 'high' },
  workspace: 'storefront · wedgey/1171-coupon-rounding',
  startedAt: minsAgo(22),
  startedBy: 'start',
  lastActivityAt: minsAgo(1),
  lastReadAt: minsAgo(0),
  readError: null,
  hasSession: true,
  error: null,
  ...extra
})

export const taskSteps = (): Step[] => [step('Read the current README', 'Done'), step('Write the new section', 'Doing', { startedAt: minsAgo(4) }), step('Open the PR', 'To do')]

/** The README task, running, 1 of 3 steps done. */
export const taskRun = (extra: Partial<Run> = {}): Run => ({
  id: 'task:run_readme',
  kind: 'task',
  number: null,
  title: 'Update the README for release 0.3.5',
  url: null,
  state: 'Running',
  steps: taskSteps(),
  prs: [],
  question: null,
  lanes: [],
  profile: { agent: 'claude', model: 'sonnet 5.5', effort: 'medium' },
  workspace: 'storefront · main',
  startedAt: minsAgo(6),
  startedBy: 'start',
  lastActivityAt: minsAgo(1),
  lastReadAt: null,
  readError: null,
  hasSession: true,
  error: null,
  ...extra
})

const done = (s: Step): Step => ({ ...s, state: 'Done', waitsFor: [], startedAt: null })

export const merged = (): Run => issueRun({ state: 'Merged', steps: issueSteps().map(done), prs: [pr(1176, 'Merged', { done: 12, total: 12, running: false }, 'Approved')], lastActivityAt: minsAgo(12), hasSession: false })
export const mergeReady = (): Run => issueRun({ state: 'Merge-ready', steps: issueSteps().map(done), prs: [pr(1176, 'Open', { done: 12, total: 12, running: false }, 'Approved')] })
export const checksFailing = (): Run => issueRun({ prs: [pr(1176, 'Draft', { done: 10, total: 12, failing: 2, running: false })] })
export const noSteps = (): Run =>
  issueRun({ id: `${repo}#1172`, number: 1172, title: 'Footer links open in the same tab', url: `https://github.com/${repo}/issues/1172`, state: 'Running', steps: [], prs: [], startedBy: 'prompt' })
export const loadingRun = (): Run => issueRun({ state: 'Running', steps: [], prs: [], hasSession: false, profile: null, workspace: null, lastActivityAt: null })
export const issueNeedsYou = (): Run => issueRun({ state: 'Needs you', question: { text: 'Round the coupon total half up, or half even?', askedAt: minsAgo(2), replySupported: true } })
export const stuck = (): Run =>
  issueRun({ state: 'Stuck', lastActivityAt: minsAgo(34), steps: issueSteps().map((s) => (s.state === 'Doing' ? { ...s, startedAt: minsAgo(34) } : s)) })
export const staleRead = (): Run => issueRun({ lastReadAt: minsAgo(4), readError: { source: 'github', message: 'gh: could not reach github.com' } })

export const taskNeedsYou = (): Run => taskRun({ state: 'Needs you', question: { text: 'Keep the 0.3.4 section, or replace it?', askedAt: minsAgo(2), replySupported: false } })
export const taskFailed = (): Run =>
  taskRun({
    state: 'Failed',
    steps: [step('Read the current README', 'Done'), step('Write the new section', 'Done'), step('Run the e2e spec', 'Failed', { error: 'Spec times out after 120 s.' }), step('Open the PR', 'To do')],
    lastActivityAt: minsAgo(2),
    error: 'Run the e2e spec failed: Spec times out after 120 s.'
  })
export const taskStopped = (): Run => taskRun({ state: 'Stopped', steps: [step('Read the current README', 'Done'), step('Write the new section', 'To do'), step('Open the PR', 'To do')], lastActivityAt: minsAgo(2) })
/** The issue was closed as not planned before any PR merged. */
export const canceledRun = (): Run => issueRun({ state: 'Canceled', prs: [], lastActivityAt: minsAgo(5), hasSession: false })
export const taskDone = (): Run => taskRun({ state: 'Done', steps: [step('Read the current README', 'Done'), step('Write the new section', 'Done')], lastActivityAt: minsAgo(2), hasSession: false })
export const taskDoneWithPr = (): Run => taskRun({ state: 'Merged', steps: taskSteps().map(done), prs: [pr(1180, 'Merged', { done: 4, total: 4, running: false })], lastActivityAt: minsAgo(6), hasSession: false })
export const taskOther = (): Run => taskRun({ id: 'task:run_footer', title: 'Tidy the footer styles', startedAt: minsAgo(3) })

const lane = (id: string, title: string, state: RunLane['state'], extra: Partial<RunLane> = {}): RunLane => ({
  id, title, state, profile: { agent: 'claude', model: 'opus 5.5', effort: 'high' }, prs: [], lastActivityAt: minsAgo(1), hasSession: true, holdsLane: true, question: null, ...extra
})
/** #1171 split into 2 lanes, each its own PR. */
export const splitRun = (): Run =>
  issueRun({ state: 'Running', prs: [], lanes: [lane('task_api', 'API change', 'Running'), lane('task_ui', 'UI change', 'PR open', { prs: [pr(1177, 'Open')] })] })

const ev = (type: RunActivityEvent['type'], runId: string, m: number, extra: Partial<RunActivityEvent> = {}): RunActivityEvent => ({ type, runId, at: minsAgo(m), ...extra })
export const runActivity = (): RunActivityEvent[] => [
  ev('Step started', `${repo}#1171`, 4, { step: 'Fix rounding in cart totals' }),
  ev('Step started', 'task:run_readme', 4, { step: 'Write the new section' }),
  ev('Step done', 'task:run_readme', 5, { step: 'Read the current README' }),
  ev('Split into lanes', `${repo}#1171`, 9, { lanes: 2 }),
  ev('Step done', `${repo}#1171`, 12, { step: 'Write a failing test' })
]
