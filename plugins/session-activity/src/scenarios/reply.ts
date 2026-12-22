// The seven states of L3: the box at rest, sending, not sent, sent, empty, the fallback, and a question from another epic.
import type { CheckScenario } from 'orca/testing'
import { countEpic } from '../model/count'
import type { Ticket } from '../model/types'
import type { ReplyRecord } from '../panel/reply-box/state'
import { epic, epicB, ticket } from './shell-fixtures'
import { epicWith } from './ticket-row'

const mins = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
const QUESTION = "The spec shows two empty states for a user with no orders. Use the catalog's existing empty state, or draw a new one with a 'Browse products' button?"
const TEXT = "Use the catalog's existing empty state."
const asking = (extra: Partial<Ticket['question'] & object> = {}): Ticket =>
  ticket(1103, 1107, 'Empty and error states', 'Needs you', { question: { text: QUESTION, askedAt: mins(6), replySupported: true, ...extra } })

const open = (t: Ticket, replies: Record<string, ReplyRecord> = {}) => ({
  persisted: { plugin: { 'open-tickets': { [t.id]: true }, replies } }
})
const rec = (t: Ticket, status: ReplyRecord['status'], text: string): Record<string, ReplyRecord> => ({
  [t.id]: { status, text, at: Date.now(), askedAt: t.question?.askedAt ?? '' }
})
const serve = (t: Ticket, status?: ReplyRecord['status'], text = ''): CheckScenario => ({
  requests: { 'epics.get': { epics: [epicWith([t])], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } },
  ...open(t, status ? rec(t, status, text) : {})
})

const sentTicket = (): Ticket => {
  const t = asking()
  return { ...t, state: 'Running', question: null, branch: 'wedgey/1107-empty-states' }
}

// The other epic's question tops the panel; its row is the open one.
const other = (): CheckScenario => {
  const mine = asking()
  const theirs = ticket(1140, 1146, 'Undo history list', 'Needs you', { question: { text: 'Show the undo history newest first, or oldest first?', askedAt: mins(2), replySupported: true } })
  const failed = ticket(1103, 1112, 'Seed data for e2e', 'Failed', { error: 'check failed twice' })
  const a = epic(1103, 'Order history: list and detail', [mine, failed], { counts: countEpic([mine, failed], 3) })
  const b = epic(1140, 'Cart undo changes', [theirs], { startedAt: epicB().startedAt, counts: countEpic([theirs], 3) })
  return {
    requests: { 'epics.get': { epics: [b, a], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } },
    persisted: { plugin: { 'open-epics': { [a.id]: true, [b.id]: true }, 'open-tickets': { [theirs.id]: true } } }
  }
}

export const reply: Record<string, CheckScenario> = {
  'reply-rest': serve(asking()),
  'reply-sending': serve(asking(), 'sending', TEXT),
  'reply-not-sent': serve(asking(), 'failed', TEXT),
  'reply-sent': serve(sentTicket(), 'sent', TEXT),
  'reply-empty': serve(asking(), 'empty', ''),
  'reply-fallback': serve(asking({ replySupported: false })),
  'reply-other-epic': other()
}
