import { countEpic } from '../../model/count'
import type { Model, Question, Ticket } from '../../model/types'

/** What a reply box reads of a ticket or a run. */
export type Asker = { state: string; question: Question | null }
import type { ReplyRecord } from './state'

/** A send older than this never answered; the box takes the text back as a draft. */
export const SENDING_STALE_MS = 60_000

/** How long a sent reply shows; a change the panel never saw cannot bring it back later. */
export const SENT_SHOWN_MS = 10 * 60_000

export type Mode = 'none' | 'rest' | 'sending' | 'failed' | 'empty' | 'sent' | 'fallback'

/** The record that belongs to the question now open; a record for an older question is not this box's. */
export function currentOf(ticket: Asker, rec: ReplyRecord | undefined): ReplyRecord | undefined {
  const asked = ticket.state === 'Needs you' ? ticket.question : null
  return rec && (!asked || rec.askedAt === asked.askedAt) ? rec : undefined
}

export function modeOf(ticket: Asker, rec: ReplyRecord | undefined, now: number): Mode {
  const asked = ticket.state === 'Needs you' ? ticket.question : null
  const current = currentOf(ticket, rec)
  // A sent reply shows while the lane runs, or while a refresh still reports the same question; any later state drops it.
  if (current?.status === 'sent' && now - current.at < SENT_SHOWN_MS && (ticket.state === 'Running' || asked)) return 'sent'
  if (!asked) return 'none'
  if (!asked.replySupported) return 'fallback'
  if (!current || current.status === 'draft') return 'rest'
  if (current.status === 'sending') return now - current.at > SENDING_STALE_MS ? 'rest' : 'sending'
  return current.status === 'sent' ? 'rest' : current.status
}

/** What the panel shows the moment a reply lands, before the worker's own refresh arrives. Only the question that was answered is touched. */
export function answered(model: Model, ticketId: string, askedAt: string): Model {
  const open = (t: { id: string } & Asker) => t.id === ticketId && t.state === 'Needs you' && t.question?.askedAt === askedAt
  return {
    ...model,
    runs: model.runs.map((r) => (open(r) ? { ...r, state: 'Running' as const, question: null } : r)),
    epics: model.epics.map((epic) => {
      if (!epic.tickets.some(open)) return epic
      const tickets = epic.tickets.map((t) => (open(t) ? { ...t, state: 'Running' as const, question: null } : t))
      return { ...epic, tickets, counts: countEpic(tickets, epic.counts.cap) }
    })
  }
}

/** The records still worth keeping for this model (tickets and runs); a sent record must not come back when one runs again later. */
export function pruned(replies: Record<string, ReplyRecord>, model: Model, now: number): Record<string, ReplyRecord> {
  const tickets = new Map<string, Asker>([...model.epics.flatMap((e) => e.tickets), ...model.runs].map((t) => [t.id, t]))
  const keep = Object.entries(replies).filter(([id, rec]) => {
    const t = tickets.get(id)
    // Only sent records go: an empty or partial model must not delete text the user is still typing.
    return rec.status !== 'sent' || (t && modeOf(t, rec, now) === 'sent')
  })
  return keep.length === Object.keys(replies).length ? replies : Object.fromEntries(keep)
}
