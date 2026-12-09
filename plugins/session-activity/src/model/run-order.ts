// Shared by the worker and the panel: one short name and one attention order for every run.
import type { Run, RunState } from './types'

/** The short name where space is tight: `#1171`, or a task's first 3 words. */
export const shortName = (r: Pick<Run, 'kind' | 'number' | 'title'>): string => {
  if (r.kind === 'issue') return `#${r.number}`
  const words = r.title.trim().split(/\s+/)
  return words.length > 3 ? `${words.slice(0, 3).join(' ')}…` : r.title.trim()
}

/** Attention order (canon §12b): the lower, the sooner the owner should look. */
export const ATTENTION: Record<RunState, number> = {
  'Needs you': 0,
  Failed: 1,
  Stuck: 2,
  Stopped: 3,
  'Merge-ready': 4,
  Running: 5,
  'PR open': 5,
  'In review': 5,
  Merged: 6,
  Done: 6,
  Canceled: 6
}
