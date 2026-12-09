import { assert, test } from 'orca/testing'
import { epicWith } from '../scenarios/status-bar'
import type { Run, Step } from '../model/types'
import { runWith } from './fixtures'
import { statusBarFor } from './status-bar'

const item = (...e: ReturnType<typeof epicWith>[]) => statusBarFor(e)
const shows = (text: string, tone: string, tooltip?: string, ...e: ReturnType<typeof epicWith>[]) => {
  const got = item(...e) as any
  assert.equal(got.text, text)
  assert.equal(got.tone, tone)
  if (tooltip) assert.equal(got.tooltip, tooltip)
}

test('no epics: no item', () => assert.deepEqual(item(), { visible: false }))
test('one epic, nothing waiting: accent with progress', () => shows('#1103 · 1 of 9 merged', 'accent', 'Epic #1103: 1 of 3 lanes active', epicWith(1103, 9, 1, ['Running'])))
test('one epic, a lane needs you: warning', () =>
  shows('#1103 · 1 needs you · 1 of 9 merged', 'warning', 'Epic #1103: 1 of 3 lanes active, 1 needs you', epicWith(1103, 9, 1, ['Needs you'])))
test('a stuck lane counts as needs you', () => shows('#1103 · 1 needs you · 1 of 9 merged', 'warning', undefined, epicWith(1103, 9, 1, ['Stuck'])))
test('one epic, a lane failed: danger beats needs you', () =>
  shows('#1103 · 1 failed', 'danger', 'Epic #1103: 1 of 3 lanes active, 1 needs you, 1 failed', epicWith(1103, 9, 1, ['Needs you', 'Failed'])))
test('one epic, merge-ready: accent', () => shows('#1103 · 7 of 9 merged', 'accent', undefined, epicWith(1103, 9, 7, ['Merge-ready'])))
test('one epic, all merged: success', () => shows('#1103 · all 9 merged', 'success', undefined, epicWith(1103, 9, 9, [], { end: 'done' })))
test('two epics, a lane needs you: the tooltip names the ticket', () =>
  shows('2 epics · 1 needs you', 'warning', 'Epic #1103: 1 of 3 lanes active, #1104 needs you\nEpic #1140: 1 of 3 lanes active', epicWith(1103, 9, 1, ['Needs you']), epicWith(1140, 3, 0, ['Running'])))
test('two epics, one failed', () => shows('2 epics · 1 failed', 'danger', undefined, epicWith(1103, 9, 1, ['Failed']), epicWith(1140, 3, 0, ['Running'])))
test('two epics, accent shows the summed progress', () => shows('2 epics · 2 of 12 merged', 'accent', undefined, epicWith(1103, 9, 1, ['Running']), epicWith(1140, 3, 1, ['Running'])))
test('two epics, all merged: success', () => shows('2 epics · all 12 merged', 'success', undefined, epicWith(1103, 9, 9), epicWith(1140, 3, 3)))

test('many epics: the tooltip stays under the host cap and ends with +N more', () => {
  const many = Array.from({ length: 12 }, (_, i) => epicWith(1000 + i, 9, 1, ['Needs you', 'Failed']))
  const tip = (item(...many) as any).tooltip as string
  assert.ok(tip.length <= 256)
  assert.match(tip.split('\n').at(-1)!, /^\+\d+ more$/)
})

const merged = { number: 1176, url: 'https://github.com/wedgey/storefront/pull/1176', state: 'Merged', checks: { done: 1, total: 1, failing: 0, running: false }, review: null } as const
const bar = (epics: ReturnType<typeof epicWith>[], ...runs: Run[]) => statusBarFor(epics, runs) as any

test('one run names itself: steps while it runs, then the word for its state, with its tone', () => {
  const five: Step['state'][] = ['Done', 'Done', 'Doing', 'To do', 'Blocked']
  const cases: [Run, string, string][] = [
    [runWith('issue', 'PR open', five), '#1171 · 2/5 steps', 'accent'],
    [runWith('task', 'Running', ['Done', 'Doing', 'To do']), 'README task · 1/3 steps', 'accent'],
    [runWith('task', 'Running'), 'README task · running', 'accent'],
    [runWith('issue', 'Needs you', five), '#1171 · needs you', 'warning'],
    [runWith('issue', 'Stuck', five), '#1171 · needs you', 'warning'],
    [runWith('task', 'Failed', ['Done', 'Failed']), 'README task · failed', 'danger'],
    [runWith('task', 'Stopped', ['Done', 'To do']), 'README task · stopped', 'warning'],
    [runWith('issue', 'Merge-ready', five), '#1171 · ready to merge', 'success'],
    [runWith('issue', 'Merged', five, { prs: [merged] }), '#1171 · done', 'success'],
    [runWith('task', 'Done', ['Done']), 'README task · done', 'success'],
    [runWith('task', 'Running', ['Doing'], { title: 'Update the README for release 0.3.5' }), 'Update the README… · 0/1 steps', 'accent']
  ]
  for (const [r, text, tone] of cases) {
    const got = bar([], r)
    assert.equal(got.text, text)
    assert.equal(got.tone, tone, text)
  }
  assert.equal(bar([], runWith('issue', 'PR open', five)).tooltip, 'Issue #1171: PR open, 2/5 steps')
  assert.equal(bar([], runWith('task', 'Running', ['Done', 'Doing', 'To do'])).tooltip, 'README task: 1/3 steps')
  assert.equal(bar([], runWith('task', 'Running')).tooltip, 'README task: running')
  assert.equal(bar([], runWith('task', 'Done', ['Done'])).tooltip, 'README task: done')
})

test('several runs, epics included: "2 runs · 1 needs you · 1 failed", one tooltip line each, attention first', () => {
  const epic = epicWith(1103, 9, 1, ['Needs you', 'Failed'])
  const task = runWith('task', 'Running', ['Done', 'Doing', 'To do'])
  assert.deepEqual(bar([epic], task), { visible: true, text: '2 runs · 1 needs you · 1 failed', tone: 'danger', tooltip: 'Epic #1103: 1 needs you, 1 failed · 1 of 9 merged\nREADME task: 1/3 steps' })
  const quiet = bar([epicWith(1103, 9, 1, ['Running'])], runWith('issue', 'Needs you', ['Doing']), task)
  assert.equal(quiet.text, '3 runs · 1 needs you')
  assert.equal(quiet.tone, 'warning')
  assert.equal(quiet.tooltip, 'Issue #1171: needs you, 0/1 steps\nEpic #1103: 1 of 9 merged\nREADME task: 1/3 steps')
  assert.deepEqual([bar([], task, runWith('issue', 'PR open')).text, bar([], task, runWith('issue', 'PR open')).tone], ['2 runs', 'accent'])
  const done = bar([epicWith(1103, 9, 9, [], { end: 'done' })], runWith('task', 'Done', ['Done']))
  assert.deepEqual([done.text, done.tone, done.tooltip], ['2 runs', 'success', 'Epic #1103: 9 of 9 merged\nREADME task: done'])
  assert.equal(bar([], runWith('task', 'Failed', ['Failed']), runWith('issue', 'Stopped', ['To do'])).tooltip, 'README task: failed, 0/1 steps\nIssue #1171: stopped, 0/1 steps')
})

test('a Jira epic shows by key, its one asking ticket too', () => {
  const jira = (e: ReturnType<typeof epicWith>, key: string) => ({ ...e, id: key, tickets: e.tickets.map((t, i) => ({ ...t, id: `${key}-${i}` })) })
  shows('SHOP-40 · 1 needs you · 1 of 9 merged', 'warning', undefined, jira(epicWith(1103, 9, 1, ['Needs you']), 'SHOP-40'))
  assert.equal((item(jira(epicWith(1103, 9, 1, ['Needs you']), 'SHOP-40'), epicWith(1140, 3, 0)) as any).tooltip.split('\n')[0], 'Epic SHOP-40: 1 of 3 lanes active, SHOP-40-0 needs you')
})

test('a canceled ticket is out of the progress: 3 merged and 1 canceled read all 3 merged', () => {
  shows('#1103 · all 3 merged', 'success', undefined, epicWith(1103, 4, 3, ['Canceled'], { end: 'done' }))
  shows('#1103 · 1 of 3 merged', 'accent', undefined, epicWith(1103, 4, 1, ['Canceled', 'Running']))
})

test('a canceled run never reads done: it is left out of the status bar', () => {
  assert.deepEqual(statusBarFor([], [runWith('issue', 'Canceled', ['Done'])]), { visible: false })
  const got = statusBarFor([], [runWith('issue', 'Canceled', ['Done']), runWith('task', 'Running', ['Doing'])]) as any
  assert.equal(got.text, 'README task · 0/1 steps')
  assert.equal(/#1171|done/.test(got.tooltip), false)
  assert.equal((statusBarFor([epicWith(1103, 9, 1, ['Running'])], [runWith('issue', 'Canceled')]) as any).text, '#1103 · 1 of 9 merged')
})
