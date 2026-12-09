import type { Counts, LaneState } from './types'

/** The one count function: the panel and the status bar both read its result. */
export function countEpic(tickets: readonly { state: LaneState; holdsLane: boolean }[], cap: number): Counts {
  const n = (s: LaneState) => tickets.filter((t) => t.state === s).length
  return {
    merged: n('Merged'),
    // A canceled ticket is no longer work: out of the total, so the rest merged ends the epic.
    total: tickets.length - n('Canceled'),
    mergeReady: n('Merge-ready'),
    needsYou: n('Needs you'),
    stuck: n('Stuck'),
    failed: n('Failed'),
    activeLanes: tickets.filter((t) => t.holdsLane).length,
    cap
  }
}
