import { assert, test } from 'orca/testing'
import { countEpic } from './count'
import type { LaneState } from './types'

test('countEpic counts each state once, and active lanes are the lanes that hold a slot', () => {
  const states: LaneState[] = ['Queued', 'Blocked', 'Running', 'Needs you', 'PR open', 'In review', 'Merge-ready', 'Merged', 'Merged', 'Failed', 'Stuck']
  const holds = new Set<LaneState>(['Running', 'Needs you', 'In review', 'Stuck'])
  assert.deepEqual(countEpic(states.map((state) => ({ state, holdsLane: holds.has(state) })), 3), {
    merged: 2, total: 11, mergeReady: 1, needsYou: 1, stuck: 1, failed: 1, activeLanes: 4, cap: 3
  })
  assert.deepEqual(countEpic([], 5), { merged: 0, total: 0, mergeReady: 0, needsYou: 0, stuck: 0, failed: 0, activeLanes: 0, cap: 5 })
})

test('a canceled ticket counts nowhere: not merged and not in the total', () => {
  const c = countEpic([{ state: 'Merged', holdsLane: false }, { state: 'Canceled', holdsLane: false }, { state: 'Queued', holdsLane: false }], 3)
  assert.deepEqual([c.merged, c.total], [1, 2])
})
