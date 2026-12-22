import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../panel'
import type { Model } from '../model/types'
import { reply } from '../scenarios/reply'
import { issueNeedsYou, taskRun } from '../scenarios/run-fixtures'
import { SENT_SHOWN_MS, answered, currentOf, modeOf, pruned } from './reply-box/derive'

const model = (name: string) => (reply[name].requests as { 'epics.get': Model })['epics.get']
const boot = (name: string, send: unknown = { sent: true }, calls: unknown[] = []) =>
  mount(panel, {
    host: mockHost({ requests: { ...reply[name].requests, 'reply.send': (i: unknown) => (calls.push(i), send), 'session.open': (i: unknown) => (calls.push(i), { opened: true }) } as never }),
    persisted: reply[name].persisted
  })

test('at rest: the question, a labelled box, Send reply and the session link', async () => {
  const view = await boot('reply-rest')
  assert.deepEqual(view.errors, [])
  assert.ok(view.find({ type: 'Textarea' }))
  assert.ok(view.find({ type: 'Button', text: 'Send reply' }))
  assert.ok(view.find({ type: 'Link', text: 'Open orchestrator session' }))
  assert.match(String(view.find({ type: 'Callout', text: /two empty states/ })?.props.title), /two empty states/)
  await view.unmount()
})

test('an empty send sends nothing and says so', async () => {
  const calls: unknown[] = []
  const view = await boot('reply-rest', { sent: true }, calls)
  await view.press({ type: 'Button', text: 'Send reply' })
  assert.deepEqual(calls, [])
  assert.ok(view.find({ type: 'Text', text: 'Write a reply first' }))
  await view.unmount()
})

test('a failed send keeps the text and offers Try again', async () => {
  const calls: unknown[] = []
  const view = await boot('reply-rest', { sent: false, reason: 'no' }, calls)
  await view.type({ type: 'Textarea' }, 'Use the existing one.')
  await view.press({ type: 'Button', text: 'Send reply' })
  assert.deepEqual(calls, [{ ticketId: 'wedgey/orca-plugins#1107', text: 'Use the existing one.' }])
  assert.equal(view.find({ type: 'Callout', text: /Reply not sent/ })?.props.title, "Reply not sent. The orchestrator session didn't respond.")
  assert.equal(view.valueOf({ type: 'Textarea' }), 'Use the existing one.')
  assert.ok(view.find({ type: 'Button', text: 'Try again' }))
  await view.unmount()
})

test('a sent reply turns the row Running and removes the top callout', async () => {
  const view = await boot('reply-rest')
  assert.ok(view.find({ type: 'Callout', text: /#1107 needs you/ }))
  await view.type({ type: 'Textarea' }, 'Use the existing one.')
  await view.press({ type: 'Button', text: 'Send reply' })
  assert.equal(view.find({ type: 'Callout', text: /#1107 needs you/ }), null)
  assert.ok(view.find({ type: 'Badge', text: 'Running' }))
  assert.equal(view.find({ type: 'Callout', text: /Reply sent/ })?.props.title, 'Reply sent. #1107 is running again.')
  assert.ok(view.find({ type: 'Text', text: 'Your reply: Use the existing one.' }))
  await view.unmount()
})

test('the session link asks for the epic\'s orchestrator', async () => {
  const calls: unknown[] = []
  const view = await boot('reply-rest', { sent: true }, calls)
  await view.press({ type: 'Link', text: 'Open orchestrator session' })
  assert.deepEqual(calls, [{ kind: 'orchestrator', epicId: 'wedgey/orca-plugins#1103' }])
  await view.unmount()
})

test('sending locks the box and keeps its text; the fallback has no box', async () => {
  let view = await boot('reply-sending')
  assert.ok(view.find({ type: 'Spinner' }))
  assert.ok(view.find({ type: 'Button', text: 'Sending…' }))
  assert.ok(JSON.stringify(view.tree()).includes("Use the catalog's existing empty state."))
  await view.unmount()
  view = await boot('reply-fallback')
  assert.equal(view.find({ type: 'Textarea' }), null)
  assert.equal(view.find({ type: 'Callout', text: /You can reply/ })?.props.title, 'You can reply in the orchestrator session.')
  assert.ok(view.find({ type: 'Button', text: 'Open orchestrator session' }))
  await view.unmount()
})

test('the other epic scenario names both questions', async () => {
  const view = await boot('reply-other-epic')
  assert.deepEqual(view.errors, [])
  assert.ok(view.find({ type: 'Button', text: 'Reply' }))
  assert.ok(view.find({ type: 'Badge', text: '1 needs you' }), 'the open #1146 row is not counted')
  assert.ok(JSON.stringify(view.tree()).includes('1 failed'))
  assert.ok(JSON.stringify(view.tree()).includes('#1146 Undo history list · in #1140'))
  await view.unmount()
})

test('modeOf: a new question starts fresh, and a stale send is a draft', () => {
  const t = model('reply-rest').epics[0].tickets[0]
  const rec = (status: 'sent' | 'sending', askedAt: string, at = 0) => ({ status, text: 'x', at, askedAt })
  assert.equal(modeOf(t, rec('sent', 'older'), 0), 'rest')
  assert.equal(modeOf(t, rec('sent', t.question!.askedAt), 0), 'sent')
  assert.equal(modeOf(t, rec('sending', t.question!.askedAt, 0), 1000), 'sending')
  assert.equal(modeOf(t, rec('sending', t.question!.askedAt, 0), 61_000), 'rest')
  assert.equal(modeOf({ ...t, state: 'Running', question: null }, undefined, 0), 'none')
})

test('answered changes only that ticket and recounts', () => {
  const m = model('reply-rest')
  const t0 = m.epics[0].tickets[0]
  const out = answered(m, t0.id, t0.question!.askedAt)
  assert.equal(out.epics[0].tickets[0].state, 'Running')
  assert.equal(out.epics[0].counts.needsYou, 0)
  assert.equal(answered(m, 'nope', 'x').epics[0].tickets[0].state, 'Needs you')
  assert.equal(answered(m, t0.id, 'a newer question').epics[0].tickets[0].state, 'Needs you')
})

test('a rejected request is a failed send that keeps the text', async () => {
  const view = mount(panel, {
    host: mockHost({ requests: { ...reply['reply-rest'].requests, 'reply.send': () => { throw new Error('down') } } as never }),
    persisted: reply['reply-rest'].persisted
  })
  const v = await view
  await v.type({ type: 'Textarea' }, 'Keep me')
  await v.press({ type: 'Button', text: 'Send reply' })
  assert.ok(v.find({ type: 'Button', text: 'Try again' }))
  assert.equal(v.valueOf({ type: 'Textarea' }), 'Keep me')
  await v.unmount()
})

test('a new question opens an empty box, not the last answer', async () => {
  const m = model('reply-rest')
  const t = m.epics[0].tickets[0]
  const stale = { status: 'draft' as const, text: 'Old answer', at: 0, askedAt: 'older' }
  const view = await mount(panel, {
    host: mockHost({ requests: reply['reply-rest'].requests as never }),
    persisted: { plugin: { 'open-tickets': { [t.id]: true }, replies: { [t.id]: stale } } }
  })
  assert.equal(view.valueOf({ type: 'Textarea' }), '')
  await view.unmount()
  assert.equal(modeOf(t, stale, 0), 'rest')
  assert.equal(currentOf(t, stale), undefined)
})

test('a sent record is dropped once the ticket moves on, and Running shows the Reply sent item', async () => {
  const t = model('reply-rest').epics[0].tickets[0]
  const sent = { status: 'sent' as const, text: 'x', at: 0, askedAt: t.question!.askedAt }
  assert.equal(modeOf({ ...t, state: 'PR open', question: null }, sent, 0), 'none')
  assert.equal(modeOf({ ...t, state: 'Merged', question: null }, sent, 0), 'none')
  assert.equal(modeOf({ ...t, state: 'Running', question: null }, sent, 0), 'sent')
  const view = await boot('reply-sent')
  await view.toggle({ type: 'Collapsible', text: /Details/ })
  const labels = (view.find({ type: 'KeyValue' }) as unknown as { props: { items: { label: string; value: string }[] } }).props.items
  assert.deepEqual(labels.slice(-2).map((i) => i.label), ['Reply sent', 'Branch'])
  assert.ok(JSON.stringify(view.tree()).includes('Reply sent. #'))
  await view.unmount()
})

test('pruned drops a sent record once the ticket left Running, and keeps live ones', () => {
  const m = model('reply-rest')
  const t = m.epics[0].tickets[0]
  const sent = { status: 'sent' as const, text: 'x', at: 0, askedAt: t.question!.askedAt }
  const withState = (state: 'Running' | 'PR open') => ({ ...m, epics: [{ ...m.epics[0], tickets: [{ ...t, state, question: null }] }] })
  assert.deepEqual(Object.keys(pruned({ [t.id]: sent }, withState('Running'), 0)), [t.id])
  assert.deepEqual(pruned({ [t.id]: sent }, withState('PR open'), 0), {})
  assert.deepEqual(pruned({ gone: sent }, m, 0), {})
  const draft = { status: 'draft' as const, text: 'typing', at: 0, askedAt: 'older' }
  const same = { [t.id]: draft }
  assert.equal(pruned(same, { epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }, 0), same)
  assert.equal(modeOf({ ...t, state: 'Running', question: null }, sent, SENT_SHOWN_MS + 1), 'none')
  assert.equal(modeOf(t, sent, SENT_SHOWN_MS + 1), 'rest')
  assert.deepEqual(pruned({ [t.id]: sent }, m, SENT_SHOWN_MS + 1), {})
})

test('the sending box is disabled', async () => {
  const view = await boot('reply-sending')
  assert.ok(JSON.stringify(view.find({ type: 'Textarea' })).includes('"disabled":true'))
  assert.ok(JSON.stringify(view.find({ type: 'Button', text: 'Sending…' })).includes('"disabled":true'))
  await view.unmount()
})

test('a run reply: answered sets only that run Running, and pruned keeps its sent record while it runs', () => {
  const run = issueNeedsYou()
  const m = { epics: [], runs: [run, taskRun()], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }
  const out = answered(m, run.id, run.question!.askedAt)
  assert.deepEqual(out.runs.map((r) => [r.state, r.question]), [['Running', null], ['Running', null]])
  assert.equal(answered(m, run.id, 'a newer question').runs[0].state, 'Needs you')
  const sent = { status: 'sent' as const, text: 'Half up.', at: 0, askedAt: run.question!.askedAt }
  assert.deepEqual(Object.keys(pruned({ [run.id]: sent }, out, 0)), [run.id])
  assert.deepEqual(pruned({ [run.id]: sent }, { ...m, runs: [{ ...run, state: 'Merged', question: null }] }, 0), {})
})
