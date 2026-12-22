import { Badge, Box, Collapsible, KeyValue, List, ListItem, Progress, Row, Stack, Text, read, update } from 'orca'
import type { Epic, Ticket } from '../model/types'
import type { TicketRowProps } from './seams'
import { LaneLink } from './lane-link'
import { ReplyBox } from './reply-box'
import { currentOf, modeOf } from './reply-box/derive'
import { repliesAtom } from './reply-box/state'
import { labelOf } from '../model/label'
import { ago, numberOf, stateTone } from './shell-derive'
import { detailItems, foldedLine, hiddenWhenOpen, issueUrl, openLine, subtaskProgress } from './ticket-row/derive'
import { PrParts } from './pr-parts'
import { AgentText } from './work'
import { openDetailsAtom } from './shell-state'
import { StepState } from './steps'
import { WebLink } from './web-link'

/** Beside the description a Badge needs this much room; under it the Row wraps and the Badge drops below. */
const TITLE_MIN_WIDTH = 180
// width 0% keeps a long title from sizing the Box: without it the title's full length decides the wrap and the Badge drops at any width.
const TITLE_BASIS = '0%'

/** "Issue", then each PR newest first with its facts. */
function LinksRow({ ticket }: { ticket: Ticket }) {
  return (
    <Row gap="sm" align="center" wrap>
      <WebLink href={ticket.url}>Issue</WebLink>
      {ticket.prs.map((pr) => <PrParts key={pr.number} pr={pr} />)}
    </Row>
  )
}

function Blockers({ ticket, epic }: { ticket: Ticket; epic: Epic }) {
  if (ticket.blockers.length === 0) return null
  return (
    <Row gap="sm" align="center" wrap>
      <Text muted size="xs">Blocked by</Text>
      {ticket.blockers.map((b) => <WebLink key={b} href={issueUrl(b, epic)}>{`#${numberOf(b)}`}</WebLink>)}
    </Row>
  )
}

/** What an epic shows of its tickets, for a ticket: how many are done, and each with its state, its page and its own PR. */
function Subtasks({ ticket }: { ticket: Ticket }) {
  if (!ticket.subtasks) return null
  const progress = subtaskProgress(ticket)
  return (
    <Stack gap="xs">
      {progress && (progress.bar ? <Progress label={progress.label} value={progress.value} /> : <Text size="xs">{progress.label}</Text>)}
      <List label="Subtasks">
        {ticket.subtasks.map((s) => (
          <ListItem key={s.id} title={`${labelOf(s.id)} ${s.title}`} description={s.status} icon={s.state === 'Done' ? 'check' : undefined}>
            <Row gap="sm" align="center" wrap>
              <WebLink href={s.url}>Issue</WebLink>
              {s.pr && <WebLink href={s.pr.url}>{`PR #${s.pr.number}`}</WebLink>}
              <StepState state={s.state} />
            </Row>
          </ListItem>
        ))}
      </List>
    </Stack>
  )
}

/** The open row. Its order never moves: links, blockers, subtasks, note, error and lane link, the reply, then Details. */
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
  const details = read(openDetailsAtom)[ticket.id] ?? false
  return (
    <Stack gap="sm">
      <Text weight="medium">{ticket.title}</Text>
      <AgentText agent={ticket.agent} now={now} />
      <LinksRow ticket={ticket} />
      <Blockers ticket={ticket} epic={epic} />
      <Subtasks ticket={ticket} />
      {note && <Text size="xs">{`First try failed: ${note}`}</Text>}
      {ticket.state === 'Failed' && ticket.error && <Text size="xs" tone="danger">{ticket.error}</Text>}
      {(ticket.state === 'Failed' || ticket.state === 'Stuck' || ticket.agent) && ticket.state !== 'Needs you' && ticket.hasSession && <LaneLink ticketId={ticket.id} place="row" />}
      <ReplyBox ticket={ticket} epic={epic} now={now} />
      {items.length > 0 && (
        <Collapsible title="Details" open={details} onChange={(o) => update(openDetailsAtom, (m) => ({ ...m, [ticket.id]: o }))}>
          <KeyValue label={`Ticket ${labelOf(ticket.id)}`} items={items} />
        </Collapsible>
      )}
    </Stack>
  )
}

export function TicketRow({ ticket, epic, open, onOpenChange, now }: TicketRowProps) {
  const line = open ? openLine(ticket, now) : foldedLine(ticket, now)
  return (
    <Row gap="sm" align="start" wrap>
      <Box grow width={TITLE_BASIS} minWidth={TITLE_MIN_WIDTH}>
        <Collapsible title={open ? labelOf(ticket.id) : `${labelOf(ticket.id)} ${ticket.title}`} description={open && hiddenWhenOpen(ticket, line) ? undefined : line ?? undefined} open={open} onChange={onOpenChange}>
          <Detail ticket={ticket} epic={epic} now={now} />
        </Collapsible>
      </Box>
      {/* shortcut: at 220 the Row wraps the Badge under the open body, not to line 2; fine once a host Collapsible takes a trailing slot. */}
      <Box paddingY="sm">
        <Badge tone={stateTone(ticket.state)}>{ticket.state}</Badge>
      </Box>
    </Row>
  )
}
