// Hand-built models for the shell's scenarios and tests. Times are relative to load so "asked N min ago" reads the same.
import { countEpic } from '../model/count'
import type { ActivityEvent, Epic, LaneState, Model, Ticket } from '../model/types'

const T0 = Date.now()
const minsAgo = (m: number) => new Date(T0 - m * 60_000).toISOString()

export function ticket(epicNumber: number, number: number, title: string, state: LaneState, extra: Partial<Ticket> = {}): Ticket {
  const live = ['Running', 'Needs you', 'PR open', 'In review', 'Merge-ready'].includes(state)
  return {
    id: `wedgey/orca-plugins#${number}`,
    number,
    title,
    url: `https://github.com/wedgey/orca-plugins/issues/${number}`,
    state,
    profile: live ? { agent: 'claude', model: 'sonnet', effort: 'medium' } : null,
    planned: false,
    retry: { count: 0, max: 1, firstProfile: null, firstError: null },
    prs: [],
    verdict: null,
    blockers: [],
    branch: null,
    startedAt: live ? minsAgo(30) : null,
    lastActivityAt: live ? minsAgo(2) : null,
    error: null,
    hasSession: live,
    holdsLane: live,
    question: null,
    agent: null,
    ...extra
  }
}

export function epic(number: number, title: string, tickets: Ticket[], extra: Partial<Epic> = {}): Epic {
  return {
    id: `wedgey/orca-plugins#${number}`,
    title,
    url: `https://github.com/wedgey/orca-plugins/issues/${number}`,
    source: { kind: 'github' },
    counts: countEpic(tickets, 3),
    startedAt: minsAgo(120),
    startedBy: 'start-epic',
    hasOrchestrator: true,
    end: 'running',
    mergeReadyPrs: [],
    failed: null,
    lastReadAt: minsAgo(1),
    readError: null,
    tickets,
    ...extra
  }
}

const asks = (text: string, m: number) => ({ text, askedAt: minsAgo(m), replySupported: true })

export const epicA = (): Epic =>
  epic(1103, 'Order history: list and detail', [
    ticket(1103, 1104, 'Order list page', 'Merged'),
    ticket(1103, 1105, 'Order details', 'In review', { prs: [{ number: 31, url: 'https://github.com/wedgey/orca-plugins/pull/31', state: 'Open', checks: { done: 3, total: 3, failing: 0, running: false }, review: null }], verdict: { state: 'changes requested', findings: 2 } }),
    ticket(1103, 1107, 'Empty and error states', 'Needs you', { question: asks('Should an empty history show the Start epic button, or only a short line saying there is nothing yet?', 6) }),
    ticket(1103, 1109, 'Copy and message keys', 'Queued'),
    ticket(1103, 1112, 'Seed data for e2e', 'Failed', { error: 'check failed twice', retry: { count: 1, max: 1, firstProfile: null, firstError: 'check failed' } })
  ])

export const epicB = (): Epic =>
  epic(1140, 'Cart undo changes', [
    ticket(1140, 1141, 'Invoice list', 'Running'),
    ticket(1140, 1142, 'Payment methods', 'Blocked', { blockers: ['wedgey/orca-plugins#1141'] }),
    ticket(1140, 1143, 'Receipts', 'Queued')
  ], { startedAt: minsAgo(40) })

export const loadingEpic = (): Epic => epic(1103, 'wedgey/orca-plugins#1103', [], { lastReadAt: null, counts: countEpic([], 3) })

const act = (type: ActivityEvent['type'], epicId: string, ticketId: string | null, m: number, detail?: ActivityEvent['detail']): ActivityEvent => ({ type, epicId, ticketId, at: minsAgo(m), ...(detail && { detail }) })
const id = (n: number) => `wedgey/orca-plugins#${n}`

export const activity = (): ActivityEvent[] => [
  act('Needs you', id(1103), id(1107), 6),
  act('Reviewer verdict', id(1103), id(1105), 14, { verdict: { state: 'changes requested', findings: 2 } }),
  act('PR opened', id(1103), id(1105), 25, { pr: { number: 31, url: 'https://github.com/wedgey/orca-plugins/pull/31' } }),
  act('Merged', id(1103), id(1104), 61, { pr: { number: 30, url: 'https://github.com/wedgey/orca-plugins/pull/30' } }),
  act('Failed after retry', id(1103), id(1112), 90, { retry: { count: 1, max: 1 } }),
  act('Lane started', id(1103), id(1105), 118),
  act('Epic started', id(1103), null, 120)
]

/** Newest start first, as the worker lists them; the shell reorders. */
/** The shared cap as the worker counts it: every epic's live lanes against one cap. */
const modelOf = (epics: Model['epics']): Model => ({ epics, runs: [], workspaces: [], lanes: { inUse: epics.reduce((n, e) => n + e.counts.activeLanes, 0), cap: 3 }, activity: activity() })
export const twoEpics = (): Model => modelOf([epicB(), epicA()])
export const oneEpic = (): Model => modelOf([epicA()])

/** An epic shown only because a worktree links it: no Orca run, so tickets carry GitHub's state alone. */
export const linkedEpic = (): Model =>
  modelOf([
    epic(
      1160,
      'Saved carts',
      [
        ticket(1160, 1161, 'Cart storage', 'Merged'),
        ticket(1160, 1162, 'Restore cart on sign-in', 'PR open', {
          profile: null,
          hasSession: false,
          holdsLane: false,
          startedAt: null,
          lastActivityAt: null,
          prs: [{ number: 44, url: 'https://github.com/wedgey/orca-plugins/pull/44', state: 'Open', checks: { done: 2, total: 3, failing: 0, running: true }, review: null }]
        }),
        ticket(1160, 1163, 'Cart badge count', 'Queued'),
        ticket(1160, 1164, 'Expired cart notice', 'Queued')
      ],
      { startedAt: null, startedBy: null, hasOrchestrator: false }
    )
  ])
