import { Badge, Box, Collapsible, KeyValue, Link, Row, Stack, Text, plugin } from 'orca'
import type { Epic, Ticket } from '../model/types'
import type { TicketRowProps } from './seams'
import { numberOf, stateTone } from './shell-derive'
import { detailItems, foldedLine, hiddenWhenOpen, issueUrl, prFacts } from './ticket-row/derive'

/** Beside the description a Badge needs this much room; under it the Row wraps and the Badge drops below. */
const TITLE_MIN_WIDTH = 180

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
  const items = detailItems(ticket, epic, now)
  const note = ticket.state !== 'Failed' ? ticket.retry.firstError : null
  const openLane = <Link onPress={() => void plugin.request('session.open', { kind: 'lane', ticketId: ticket.id })}>Open lane session</Link>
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
      {(ticket.state === 'Failed' || ticket.state === 'Stuck') && ticket.hasSession && openLane}
      {/* #14 mounts the Needs-you reply box here, last, after everything above. */}
    </Stack>
  )
}

export function TicketRow({ ticket, epic, open, onOpenChange, now }: TicketRowProps) {
  const line = foldedLine(ticket, now)
  const description = open && hiddenWhenOpen(ticket) ? undefined : line ?? undefined
  return (
    <Row gap="sm" align="start" wrap>
      <Box grow minWidth={TITLE_MIN_WIDTH}>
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
