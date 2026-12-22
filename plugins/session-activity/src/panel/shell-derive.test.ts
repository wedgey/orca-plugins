import { assert, test } from 'orca/testing'
import type { ActivityEvent, Epic, RunActivityEvent, Ticket } from '../model/types'
import { ago, askedLine, callouts, clamp, epicTitle, eventLine, foldedAsks, runEventLine, lanesInUse, lanesOf, laneLine, profileLine, sourceName, stateTone, totals, trackerName } from './shell-derive'

const NOW = Date.parse('2026-12-06T12:00:00Z')
const min = (n: number) => new Date(NOW - n * 60_000).toISOString()
const ticket = (n: number, o: Partial<Ticket> = {}): Ticket => ({
  id: `a/b#${n}`, number: n, title: `T${n}`, url: `u${n}`, state: 'Running', profile: null, planned: false,
  retry: { count: 0, max: 1, firstProfile: null, firstError: null }, prs: [], verdict: null, blockers: [], branch: null,
  startedAt: null, lastActivityAt: null, error: null, hasSession: false, holdsLane: false, question: null, agent: null, ...o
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

test('lane line 2: the ask, else last activity, warning from 30 min', () => {
  assert.deepEqual(laneLine(ticket(1, { state: 'Needs you', lastActivityAt: min(40) }), NOW), { text: 'keeps its lane while it waits', tone: undefined })
  assert.deepEqual(laneLine(ticket(1, { lastActivityAt: min(1) }), NOW), { text: 'last activity 1 min ago', tone: undefined })
  assert.deepEqual(laneLine(ticket(1, { lastActivityAt: min(29) }), NOW), { text: 'last activity 29 min ago', tone: undefined })
  assert.deepEqual(laneLine(ticket(1, { state: 'Stuck', lastActivityAt: min(34) }), NOW), { text: 'last activity 34 min ago', tone: 'warning' })
  assert.equal(laneLine(ticket(1), NOW), null)
})

test('lanes in use read the one cap the model shares across epics and runs', () => {
  assert.equal(lanesInUse({ inUse: 3, cap: 3 }), '3 of 3 lanes in use')
  assert.equal(lanesInUse({ inUse: 0, cap: 2 }), '0 of 2 lanes in use')
})

test('the needs-you chip counts asks no open row shows', () => {
  const ask = (n: number) => ticket(n, { state: 'Needs you' })
  const a = epic(10, [ask(1), ticket(2)])
  const b = epic(20, [ask(3)])
  assert.equal(foldedAsks([a], {}, {}), 1, 'a folded row')
  assert.equal(foldedAsks([a], { 'a/b#1': true }, {}), 0, 'its row is open')
  assert.equal(foldedAsks([a, b], { 'a/b#1': true, 'a/b#3': true }, {}), 1, 'the second group is folded by default')
  assert.equal(foldedAsks([a, b], { 'a/b#1': true, 'a/b#3': true }, { 'a/b#20': true }), 0)
  assert.equal(foldedAsks([a, b], { 'a/b#1': true, 'a/b#3': true }, { 'a/b#10': false, 'a/b#20': true }), 1, 'the first group closed')
  assert.equal(foldedAsks([a, b], { 'a/b#1': true, 'a/b#3': true }, { 'a/b#20': true }, false), 2, 'off the Tickets tab every ask is off screen')
})

test('event lines read the detail kept with the event, not the ticket now', () => {
  const ev = (type: ActivityEvent['type'], detail?: ActivityEvent['detail'], ticketId: string | null = 'a/b#7'): ActivityEvent => ({ type, epicId: 'a/b#10', ticketId, at: min(1), detail })
  assert.equal(eventLine(ev('Reviewer verdict', { verdict: { state: 'approved', findings: 0 } })), '#7 Reviewer: Approved')
  assert.equal(eventLine(ev('Reviewer verdict', { verdict: { state: 'changes requested', findings: 2 } })), '#7 Reviewer: Changes requested (2)')
  assert.equal(eventLine(ev('Reviewer verdict', { verdict: { state: 'reviewing', findings: null } })), '#7 Reviewer: Reviewing')
  assert.equal(eventLine(ev('Reviewer verdict')), '#7 Reviewer: Reviewing')
  assert.equal(eventLine(ev('Failed after retry', { retry: { count: 1, max: 2 } })), '#7 Failed after Retry 1 of 2')
  assert.equal(eventLine(ev('Failed after retry')), '#7 Failed after Retry 1 of 1')
  assert.equal(eventLine(ev('PR opened', { pr: { number: 9, url: 'p' } })), 'PR #9 opened for #7')
  assert.equal(eventLine(ev('PR opened')), '#7 PR opened')
  assert.equal(eventLine(ev('PR opened', { pr: { number: 9, url: 'p' } }, null)), 'PR #9 opened')
  assert.equal(eventLine(ev('Merged', { pr: { number: 9, url: 'p' } })), '#7 Merged (PR #9)')
  assert.equal(eventLine(ev('Merged')), '#7 Merged')
  assert.equal(eventLine(ev('Needs you')), '#7 needs you')
  assert.equal(eventLine(ev('Needs you', undefined, null)), 'Epic #10 needs you')
  assert.equal(eventLine(ev('Lane started')), '#7 Lane started')
  assert.equal(eventLine(ev('Epic started', undefined, null)), 'Epic #10 started')
  assert.equal(eventLine(ev('Lane started', undefined, null)), 'Lane started', 'no ticket, no id')
})

test('run event lines name the step, the split or the end', () => {
  const ev = (type: RunActivityEvent['type'], extra: Partial<RunActivityEvent> = {}): RunActivityEvent => ({ type, runId: 'a/b#7', at: min(1), ...extra })
  assert.equal(runEventLine(ev('Step done', { step: 'Read the README' })), 'Step done: Read the README')
  assert.equal(runEventLine(ev('Step started', { step: 'Write it' })), 'Step started: Write it')
  assert.equal(runEventLine(ev('Split into lanes', { lanes: 2 })), 'Split into 2 lanes')
  assert.equal(runEventLine(ev('Needs you')), 'Needs you')
  assert.equal(runEventLine(ev('Failed')), 'Failed')
  assert.equal(runEventLine(ev('Stopped')), 'Stopped')
  assert.equal(runEventLine(ev('Done')), 'Done')
  assert.equal(runEventLine(ev('Done', { pr: { number: 9, url: 'p' } })), 'Done: PR #9 merged')
})

test('a Jira epic and its tickets are named by key, and its tracker and read errors say Jira', () => {
  const jira: Epic = { ...epic(40, [ticket(41, { id: 'SHOP-41' })]), id: 'SHOP-40', title: 'Checkout', source: { kind: 'jira' } }
  assert.equal(epicTitle(jira), 'SHOP-40 Checkout')
  assert.equal(epicTitle({ ...jira, title: 'SHOP-40' }), 'SHOP-40')
  assert.equal(trackerName(jira), 'Jira')
  assert.equal(trackerName(epic(1, [])), 'GitHub')
  assert.deepEqual([sourceName('jira'), sourceName('orca'), sourceName('github'), sourceName(undefined)], ['Jira', 'Orca', 'GitHub', 'GitHub'])
  const ev = (type: ActivityEvent['type'], ticketId: string | null): ActivityEvent => ({ type, epicId: 'SHOP-40', ticketId, at: min(1) })
  assert.equal(eventLine(ev('Needs you', 'SHOP-41')), 'SHOP-41 needs you')
  assert.equal(eventLine(ev('Needs you', null)), 'Epic SHOP-40 needs you')
  assert.equal(eventLine(ev('Epic started', null)), 'Epic SHOP-40 started')
})

test('a canceled ticket is grey, like Queued, and its event line reads Canceled', () => {
  assert.equal(stateTone('Canceled'), 'neutral')
  assert.equal(stateTone('Queued'), 'neutral')
  assert.equal(eventLine({ type: 'Canceled', epicId: 'a/b#10', ticketId: 'a/b#7', at: min(1) }), '#7 Canceled')
})
