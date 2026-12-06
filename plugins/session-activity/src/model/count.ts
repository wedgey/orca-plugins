import type { Counts, LaneState } from './types'

/** Lanes that hold a slot under the cap. */
export const ACTIVE_STATES: readonly LaneState[] = ['Running', 'Needs you', 'In review']

/** The one count function: the panel and the status bar both read its result. */
export function countEpic(tickets: readonly { state: LaneState }[], cap: number): Counts {
  const n = (s: LaneState) => tickets.filter((t) => t.state === s).length
  return {
    merged: n('Merged'),
    total: tickets.length,
    mergeReady: n('Merge-ready'),
    needsYou: n('Needs you'),
    stuck: n('Stuck'),
    failed: n('Failed'),
    activeLanes: tickets.filter((t) => ACTIVE_STATES.includes(t.state)).length,
    cap
  }
}
