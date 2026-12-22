// Work with no ticket or run: the workspace's own card, and an epic whose ticket is worked by a later task.
import type { CheckScenario } from 'orca/testing'
import type { AgentNow, Model, Step, Workspace } from '../model/types'
import { epic, ticket } from './shell-fixtures'
import { minsAgo, pr } from './run-fixtures'

export const agent = (state: AgentNow['state'], extra: Partial<AgentNow> = {}): AgentNow => ({ state, agent: 'claude', title: null, step: null, message: null, since: minsAgo(4), ...extra })

export const work = (extra: Partial<Workspace> = {}): Workspace => ({
  id: '|repo::/work/checkout-copy',
  title: 'Compare two checkout layouts',
  name: 'checkout-copy',
  branch: 'wedgey/checkout-copy',
  focused: true,
  shownIn: null,
  issue: null,
  pr: null,
  agent: agent('Working', { title: 'Compare two checkout layouts', step: 'Reading the cart tests' }),
  agents: 1,
  lastActivityAt: minsAgo(0),
  ...extra
})
const child = (name: string, extra: Partial<Workspace>): Workspace => work({ id: `|repo::/work/${name}`, name, branch: `wedgey/${name}`, focused: false, ...extra })

export const workModel = (workspaces: Workspace[], extra: Partial<Model> = {}): Model => ({ epics: [], runs: [], workspaces, lanes: { inUse: 0, cap: 3 }, activity: [], ...extra })

/** #1105's lane finished and a review task works in its workspace; #1106 finished with no PR; one child has no ticket. */
export const epicAtWork = (): Model => {
  const reviewing = agent('Working', { title: 'PR #1176 review: 12 fixes', step: 'Running the e2e spec' })
  const e = epic(1103, 'Order history: list and detail', [
    ticket(1103, 1104, 'Order list', 'Merged'),
    ticket(1103, 1105, 'Order details with every line item and its refunds', 'PR open', { prs: [{ ...pr(1176, 'Open'), checks: { done: 2, total: 4, failing: 2, running: false } }], agent: reviewing }),
    ticket(1103, 1106, 'Terms page', 'In review', { holdsLane: false }),
    ticket(1103, 1107, 'Reorder button', 'Queued')
  ])
  return workModel(
    [
      child('order-history', { focused: true, shownIn: e.id, agent: agent('Idle', { since: minsAgo(12) }) }),
      child('order-1105', { shownIn: e.tickets[1].id, agent: reviewing }),
      child('fix-flaky-cart', { title: 'Fix the flaky cart test', agent: agent('Working', { title: 'Fix the flaky cart test', step: 'Bash' }) }),
      child('gate-1174', { title: 'Close the content gaps', agent: null, pr: pr(1174, 'Merged') })
    ],
    { epics: [e], lanes: { inUse: 1, cap: 3 } }
  )
}

const step = (id: string, title: string, state: Step['state']): Step => ({ id, title, state, startedAt: null, waitsFor: [], error: null })
/** The session keeps its own list in an Orca run that names no ticket. */
export const todo = (): Step[] => [step('t1', 'Draw both layouts', 'Done'), step('t2', 'Measure the checkout time', 'Doing'), step('t3', 'Write the comparison', 'To do')]

/** Orca did not answer, so no ticket says Queued: only GitHub's side is known. */
const unread = (): Model => {
  const e = epic(1103, 'Order history: list and detail', [ticket(1103, 1104, 'Order list', 'Merged'), ticket(1103, 1105, 'Order details with every line item and its refunds', 'Unknown'), ticket(1103, 1106, 'Terms page', 'Unknown')], {
    readError: { source: 'orca', message: 'orca timed out' }
  })
  return workModel([], { epics: [e] })
}

/** The epic's own session waits for you. */
const asking = (): Model => {
  const m = epicAtWork()
  return { ...m, workspaces: m.workspaces.map((w, i) => (i ? w : { ...w, agent: agent('Needs you', { message: 'Merge #1105 now?' }) })) }
}

const tiles: Record<string, Model> = {
  'work-no-ticket': workModel([work()]),
  'work-needs-you': workModel([work({ agent: agent('Needs you', { message: 'Keep the old layout behind a flag?' }) })]),
  'work-linked-issue': workModel([work({ issue: { label: 'SHOP-41', title: 'Coupon total rounds down', url: 'https://example.atlassian.net/browse/SHOP-41' }, title: 'Coupon total rounds down', pr: pr(1180, 'Draft') })]),
  'work-children': workModel([work(), child('fix-flaky-cart', { title: 'Fix the flaky cart test' }), child('gate-1174', { title: 'Close the content gaps', agent: null, pr: pr(1174, 'Merged') })]),
  'work-todo': workModel([work({ steps: todo() })]),
  'work-todo-ask': workModel([work({ todo: 'ask' })]),
  'work-todo-asked': workModel([work({ todo: 'asked' })]),
  'work-epic': epicAtWork(),
  'work-run-unread': unread(),
  'work-unreachable': workModel([], { workspacesError: { lastReadAt: null } }),
  'work-orchestrator-asks': asking()
}

export const workScenarios: Record<string, CheckScenario> = Object.fromEntries(
  Object.entries(tiles).flatMap(([name, m]) => [name, `${name}-narrow`].map((n) => [n, { requests: { 'epics.get': m } }]))
)
workScenarios['work-todo-open'] = { requests: { 'epics.get': tiles['work-todo'] }, persisted: { plugin: { 'open-steps': { [work().id]: true } } } }
