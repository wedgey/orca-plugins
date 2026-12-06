import { assert, test } from 'orca/testing'
import type { ActivityEvent, Epic, Ticket } from '../model/types'
import { ago, askedLine, callouts, clamp, epicTitle, eventLine, lanesOf, laneStateLine, profileLine, totals } from './shell-derive'

const NOW = Date.parse('2026-12-06T12:00:00Z')
const min = (n: number) => new Date(NOW - n * 60_000).toISOString()
const ticket = (n: number, o: Partial<Ticket> = {}): Ticket => ({
  id: `a/b#${n}`, number: n, title: `T${n}`, url: `u${n}`, state: 'Running', profile: null, planned: false,
  retry: { count: 0, max: 1, firstProfile: null, firstError: null }, prs: [], verdict: null, blockers: [], branch: null,
  startedAt: null, lastActivityAt: null, error: null, hasSession: false, holdsLane: false, question: null, ...o
})
const epic = (n: number, tickets: Ticket[]): Epic => ({
  id: `a/b#${n}`, title: `E${n}`, url: `e${n}`, source: { kind: 'github' },
  counts: {
    merged: 0, total: tickets.length, mergeReady: 0, activeLanes: 0, cap: 3, stuck: 0,
    needsYou: tickets.filter((t) => t.state === 'Needs you').length, failed: tickets.filter((t) => t.state === 'Failed').length
  },
  startedAt: null, startedBy: null, hasOrchestrator: false, end: 'running', mergeReadyPrs: [], failed: null, lastReadAt: null, readError: null, tickets
})

test('ago reads minutes, then hours and minutes, then days', () => {
  assert.equal(ago(min(0), NOW), '1 min')
  assert.equal(ago(min(6), NOW), '6 min')
  assert.equal(ago(min(62), NOW), '1 h 02 min')
  assert.equal(ago(min(120), NOW), '2 h')
  assert.equal(ago(min(3000), NOW), '2 d')
})

test('clamp ends a long question with an ellipsis', () => {
  assert.equal(clamp('short', 10), 'short')
  assert.equal(clamp('abcdefghijkl', 10), 'abcdefghij…')
})

test('titles and asked lines use the issue number, not the owner/repo id', () => {
  assert.equal(epicTitle(epic(1103, [])), '#1103 E1103')
  assert.equal(epicTitle({ ...epic(1103, []), title: 'a/b#1103', id: 'a/b#1103' }), '#1103')
  assert.equal(askedLine(ticket(1, { question: { text: 'q', askedAt: min(6), replySupported: true } }), NOW), 'asked 6 min ago')
  assert.equal(askedLine(ticket(1), NOW), null)
})

test('totals sum the badge counts and callouts list asks newest first and failures', () => {
  const asks = [
    ticket(1, { state: 'Needs you', question: { text: 'old', askedAt: min(30), replySupported: true } }),
    ticket(2, { state: 'Needs you', question: { text: 'new', askedAt: min(3), replySupported: true } })
  ]
  const epics = [epic(10, [...asks, ticket(3, { state: 'Failed' })]), epic(20, [ticket(4, { state: 'Failed' })])]
  assert.deepEqual(totals(epics), { needsYou: 2, failed: 2 })
  const c = callouts(epics)
  assert.deepEqual(c.asks.map((a) => a.ticket.number), [2, 1])
  assert.deepEqual(c.failed.map((a) => a.ticket.number), [3, 4])
  assert.equal(c.asks[0]?.epic.id, 'a/b#10')
})

test('lanes: cards for tickets that hold a lane, queued tickets apart', () => {
  const e = epic(1, [ticket(1, { holdsLane: true }), ticket(2, { state: 'Queued' }), ticket(3, { state: 'Merged' })])
  assert.deepEqual(lanesOf(e).cards.map((t) => t.number), [1])
  assert.deepEqual(lanesOf(e).queued.map((t) => t.number), [2])
})

test('profile line names the agent, model and effort', () => {
  assert.equal(profileLine({ agent: 'claude', model: 'sonnet', effort: 'medium' }), 'Claude Code · Sonnet · medium')
  assert.equal(profileLine({ agent: 'codex', model: null, effort: null }), 'Codex')
  assert.equal(profileLine(null), undefined)
})

test('lane state line follows the ticket', () => {
  assert.equal(laneStateLine(ticket(1, { state: 'Needs you' }), NOW), 'keeps its lane while it waits')
  assert.equal(
    laneStateLine(ticket(1, { verdict: { state: 'changes requested', findings: 2 } }), NOW),
    'fixing 2 review comments'
  )
  assert.equal(laneStateLine(ticket(1, { verdict: { state: 'changes requested', findings: 1 } }), NOW), 'fixing 1 review comment')
  assert.equal(laneStateLine(ticket(1, { lastActivityAt: min(1) }), NOW), 'last activity 1 min ago')
  assert.equal(laneStateLine(ticket(1), NOW), null)
})

test('event lines read the detail kept with the event, not the ticket now', () => {
  const ev = (type: ActivityEvent['type'], detail?: ActivityEvent['detail']): ActivityEvent => ({ type, epicId: 'a/b#10', ticketId: 'a/b#1', at: min(1), detail })
  assert.equal(eventLine(ev('Reviewer verdict', { verdict: { state: 'approved', findings: 0 } })).title, 'Reviewer: Approved')
  assert.equal(eventLine(ev('Reviewer verdict', { verdict: { state: 'changes requested', findings: 2 } })).title, 'Changes requested (2)')
  assert.equal(eventLine(ev('Reviewer verdict', { verdict: { state: 'reviewing', findings: null } })).title, 'Reviewer: Reviewing')
  assert.equal(eventLine(ev('Failed after retry', { retry: { count: 1, max: 2 } })).title, 'Failed after Retry 1 of 2')
  assert.deepEqual(eventLine(ev('PR opened', { pr: { number: 9, url: 'p' } })), { title: 'PR opened', icon: 'branch', pr: { number: 9, url: 'p' } })
  assert.equal(eventLine(ev('Needs you')).icon, 'warning')
})
