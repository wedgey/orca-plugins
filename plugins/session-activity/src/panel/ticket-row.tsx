import { Badge, Box, Collapsible, KeyValue, Link, Row, Stack, Text, read } from 'orca'
import type { Epic, Ticket } from '../model/types'
import type { TicketRowProps } from './seams'
import { LaneLink } from './lane-link'
import { ReplyBox } from './reply-box'
import { currentOf, modeOf } from './reply-box/derive'
import { repliesAtom } from './reply-box/state'
import { ago, numberOf, stateTone } from './shell-derive'
import { detailItems, foldedLine, hiddenWhenOpen, issueUrl, prFacts } from './ticket-row/derive'

/** Beside the description a Badge needs this much room; under it the Row wraps and the Badge drops below. */
const TITLE_MIN_WIDTH = 180
// width 0% keeps a long title from sizing the Box: without it the title's full length decides the wrap and the Badge drops at any width.
const TITLE_BASIS = '0%'

function PrLines({ ticket }: { ticket: Ticket }) {
  return (
    <>
      {ticket.prs.map((pr) => (
        <Row key={pr.number} gap="xs" align="center" wrap>
          <Text muted size="xs">PR</Text>
          <Link href={pr.url}>{`#${pr.number}`}</Link>
          <Text size="xs">{prFacts(pr)}</Text>
        </Row>
      ))}
    </>
  )
}

function Blockers({ ticket, epic }: { ticket: Ticket; epic: Epic }) {
  if (ticket.blockers.length === 0) return null
  return (
    <Row gap="sm" align="center" wrap>
      <Text muted size="xs">Blocked by</Text>
      {ticket.blockers.map((b) => <Link key={b} href={issueUrl(b, epic)}>{`#${numberOf(b)}`}</Link>)}
    </Row>
  )
}

/** The open row. Its order never moves: id, PRs, blockers, note, KeyValue, error and link, then (#14) the reply. */
function Detail({ ticket, epic, now }: { ticket: Ticket; epic: Epic; now: number }) {
  const rec = read(repliesAtom)[ticket.id]
  const items = detailItems(ticket, epic, now)
  const replied = currentOf(ticket, rec)
  if (replied && modeOf(ticket, rec, now) === 'sent') {
    const at = items.findIndex((i) => i.label === 'Branch')
    const sent = { label: 'Reply sent', value: now - replied.at < 60_000 ? 'just now' : `${ago(new Date(replied.at).toISOString(), now)} ago` }
    items.splice(at < 0 ? items.length : at, 0, sent)
  }
  const note = ticket.state !== 'Failed' ? ticket.retry.firstError : null
  return (
    <Stack gap="sm">
      <Row gap="sm" align="center" wrap>
        <Badge tone={stateTone(ticket.state)}>{ticket.state}</Badge>
        <Link href={ticket.url}>{`#${ticket.number} on GitHub`}</Link>
      </Row>
      <PrLines ticket={ticket} />
      <Blockers ticket={ticket} epic={epic} />
      {note && <Text size="xs">{`First try failed: ${note}`}</Text>}
      {items.length > 0 && <KeyValue label={`Ticket #${ticket.number}`} items={items} />}
      {ticket.state === 'Failed' && ticket.error && <Text size="xs" tone="danger">{ticket.error}</Text>}
      {(ticket.state === 'Failed' || ticket.state === 'Stuck') && ticket.hasSession && <LaneLink ticketId={ticket.id} place="row" />}
      <ReplyBox ticket={ticket} epic={epic} now={now} />
    </Stack>
  )
}

export function TicketRow({ ticket, epic, open, onOpenChange, now }: TicketRowProps) {
  const line = foldedLine(ticket, now)
  const description = open && hiddenWhenOpen(ticket) ? undefined : line ?? undefined
  return (
    <Row gap="sm" align="start" wrap>
      <Box grow width={TITLE_BASIS} minWidth={TITLE_MIN_WIDTH}>
        <Collapsible title={`#${ticket.number} ${ticket.title}`} description={description} open={open} onChange={onOpenChange}>
          <Detail ticket={ticket} epic={epic} now={now} />
        </Collapsible>
      </Box>
      {!open && (
        <Box paddingY="sm">
          <Badge tone={stateTone(ticket.state)}>{ticket.state}</Badge>
        </Box>
      )}
    </Row>
  )
}
