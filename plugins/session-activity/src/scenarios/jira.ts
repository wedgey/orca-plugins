// A workspace links a Jira epic: tickets by key with their Jira states, one with the PR whose branch names it.
import type { CheckScenario } from 'orca/testing'
import { countEpic } from '../model/count'
import type { ActivityEvent, Model, Ticket } from '../model/types'
import { epic, ticket } from './shell-fixtures'

const site = 'https://example.atlassian.net/browse'
const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
const jira = (n: number, title: string, state: Ticket['state'], status: string, extra: Partial<Ticket> = {}): Ticket =>
  ticket(40, n, title, state, { id: `SHOP-${n}`, url: `${site}/SHOP-${n}`, status, ...extra })

const tickets = [
  jira(41, 'Coupon field', 'In review', 'In Progress', {
    branch: 'feat/41-coupon-field',
    subtasks: [
      { id: 'SHOP-51', title: 'Validate the code', url: `${site}/SHOP-51`, state: 'Done', status: 'Done', pr: null },
      { id: 'SHOP-52', title: 'Show the discount', url: `${site}/SHOP-52`, state: 'Doing', status: 'In Progress', pr: null }
    ],
    verdict: { state: 'changes requested', findings: 2 },
    prs: [{ number: 71, url: 'https://github.com/acme/shop/pull/71', state: 'Open', checks: { done: 2, total: 3, failing: 0, running: true }, review: null }]
  }),
  jira(42, 'Tax line', 'Queued', 'To Do'),
  jira(44, 'Gift wrap option', 'Canceled', 'Closed - Canceled'),
  jira(43, 'Receipt email', 'Merged', 'Done', { prs: [{ number: 66, url: 'https://github.com/acme/shop/pull/66', state: 'Merged', checks: { done: 4, total: 4, failing: 0, running: false }, review: 'Approved' }] })
]

const act = (type: ActivityEvent['type'], ticketId: string | null, m: number, detail?: ActivityEvent['detail']): ActivityEvent => ({ type, epicId: 'SHOP-40', ticketId, at: ago(m), ...(detail && { detail }) })

const model = (): Model => ({
  epics: [epic(40, 'Checkout rework', tickets, { id: 'SHOP-40', url: `${site}/SHOP-40`, source: { kind: 'jira' }, counts: countEpic(tickets, 3) })],
  runs: [],
  workspaces: [],
  lanes: { inUse: 1, cap: 3 },
  activity: [
    act('PR opened', 'SHOP-41', 12, { pr: { number: 71, url: 'https://github.com/acme/shop/pull/71' } }),
    act('Canceled', 'SHOP-44', 30),
    act('Merged', 'SHOP-43', 50, { pr: { number: 66, url: 'https://github.com/acme/shop/pull/66' } }),
    act('Epic started', null, 120)
  ]
})

const serve = (plugin: Record<string, unknown> = {}, m: Model = model()): CheckScenario => ({ requests: { 'epics.get': m }, persisted: { plugin } })
const patched = (extra: Partial<Model['epics'][number]>): Model => {
  const m = model()
  m.epics[0] = { ...m.epics[0], ...extra }
  return m
}
const open = { 'open-tickets': { 'SHOP-41': true } }

/** Shot at 350 and 220 wide. */
export const jiraEpic: Record<string, CheckScenario> = {
  'jira-epic-350': serve(open),
  'jira-epic-220': serve(open),
  'jira-lanes': serve({ tab: 'lanes' }),
  'jira-activity': serve({ tab: 'activity' }),
  // First read not back yet: "Loading SHOP-40 from Jira…".
  'jira-loading': serve({}, patched({ title: 'SHOP-40', tickets: [], lastReadAt: null, counts: countEpic([], 3) })),
  'jira-read-error': serve(open, patched({ readError: { source: 'jira', message: 'Jira is not connected' } }))
}
