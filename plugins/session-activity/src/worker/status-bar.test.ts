import { assert, test } from 'orca/testing'
import { epicWith } from '../scenarios/status-bar'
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
