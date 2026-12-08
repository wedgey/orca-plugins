import { Box, Button, Callout, Link, RelativeTime, Row, Spinner, Stack, Text, Textarea, plugin, read, update } from 'orca'
import { labelOf } from '../model/label'
import type { Epic, Model, Ticket } from '../model/types'
import { answered, currentOf, modeOf, pruned, type Asker } from './reply-box/derive'
import { repliesAtom, type ReplyRecord } from './reply-box/state'
import { modelAtom } from './shell-state'

const put = (id: string, rec: ReplyRecord) => update(repliesAtom, (m) => ({ ...m, [id]: rec }))
/** Every model path calls this; skipping one lets an old sent reply show again. */
export const pruneReplies = (model: Model) => update(repliesAtom, (m) => pruned(m, model, Date.now()))
/** The newest send per ticket; a result from an older send, or one the user has typed over, is dropped. */
const latest = new Map<string, number>()

/** Sends a ticket's reply, or a run's (`run`); the record is keyed by the ticket or run id. */
export async function send(ticket: { id: string } & Asker, text: string, run = false): Promise<void> {
  const asked = ticket.question?.askedAt ?? ''
  const token = Date.now()
  const rec = (status: ReplyRecord['status']): ReplyRecord => ({ status, text, at: token, askedAt: asked })
  latest.set(ticket.id, token)
  if (!text.trim()) return put(ticket.id, rec('empty'))
  put(ticket.id, rec('sending'))
  const result = await plugin.request('reply.send', run ? { runId: ticket.id, text } : { ticketId: ticket.id, text }).catch(() => ({ sent: false as const, reason: '' }))
  if (latest.get(ticket.id) !== token) return
  if (!result.sent) return put(ticket.id, rec('failed'))
  put(ticket.id, rec('sent'))
  update(modelAtom, (m) => (m ? answered(m, ticket.id, asked) : m))
}

/** The box's draft: typing drops the result of any send still on its way. */
export const draft = (id: string, value: string, askedAt: string) => {
  latest.delete(id)
  put(id, { status: 'draft', text: value, at: Date.now(), askedAt })
}

/** The last item of a Needs-you row's detail: the question, a box to answer it, and the way into the orchestrator session. */
export function ReplyBox({ ticket, epic, now }: { ticket: Ticket; epic: Epic; now: number }) {
  const rec = read(repliesAtom)[ticket.id]
  const mode = modeOf(ticket, rec, now)
  if (mode === 'none') return null
  const text = currentOf(ticket, rec)?.text ?? ''
  const openSession = epic.hasOrchestrator
    ? () => void plugin.request('session.open', { kind: 'orchestrator', epicId: epic.id })
    : null

  if (mode === 'sent') {
    return (
      <Stack gap="sm">
        <Callout tone="success" icon="check" title={`Reply sent. ${labelOf(ticket.id)} is running again.`} />
        <Row gap="xs" align="center" wrap>
          <Text size="xs">{`Your reply: ${text}`}</Text>
          <RelativeTime at={currentOf(ticket, rec)?.at ?? now} muted />
        </Row>
      </Stack>
    )
  }

  const question = (
    <Callout tone="warning" icon="warning" title={ticket.question?.text ?? ''} />
  )
  if (mode === 'fallback') {
    return (
      <Stack gap="sm">
        {question}
        <Callout tone="neutral" icon="info" title="You can reply in the orchestrator session." />
        {openSession && <Button variant="outline" onPress={openSession}>Open orchestrator session</Button>}
      </Stack>
    )
  }

  const sending = mode === 'sending'
  return (
    <Stack gap="sm">
      {question}
      {mode === 'failed' && <Callout tone="danger" icon="error" title="Reply not sent. The orchestrator session didn't respond." />}
      <Textarea
        label={`Reply to ${labelOf(ticket.id)}`}
        rows={3}
        value={text}
        disabled={sending}
        invalid={mode === 'empty'}
        onChange={(value) => draft(ticket.id, value, ticket.question?.askedAt ?? '')}
      />
      {mode === 'empty' && <Text size="xs" tone="danger">Write a reply first</Text>}
      <Row gap="sm" align="center" wrap>
        {sending && <Spinner label="Sending…" labelHidden />}
        <Button size="sm" disabled={sending} onPress={() => void send(ticket, text)}>
          {sending ? 'Sending…' : mode === 'failed' ? 'Try again' : 'Send reply'}
        </Button>
        {openSession && <Box paddingY="xs"><Link onPress={openSession}>Open orchestrator session</Link></Box>}
      </Row>
    </Stack>
  )
}
