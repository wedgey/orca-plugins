import { Badge, Box, Collapsible, KeyValue, Link, Row, Stack, Text, read, update } from 'orca'
import type { Epic, Lanes, Ticket } from '../model/types'
import { LaneLink } from './lane-link'
import { PrParts } from './pr-parts'
import { laneLine, lanesInUse, lanesOf, numberOf, profileLine, stateTone } from './shell-derive'
import { openLanesAtom } from './shell-state'

/** Line 2: last activity (warning once stuck) and the lane's PR with its checks. */
function LaneFacts({ ticket, now }: { ticket: Ticket; now: number }) {
  const line = laneLine(ticket, now)
  const pr = ticket.prs.find((p) => p.state === 'Open' || p.state === 'Draft')
  if (!line && !pr) return null
  return (
    <Row gap="sm" align="center" wrap>
      {line && <Text size="xs" muted={!line.tone} tone={line.tone}>{line.text}</Text>}
      {pr && <PrParts pr={pr} checksOnly />}
    </Row>
  )
}

/** A lane row: title and Badge, line 2, and on open the profile and Open lane session. Line 2 moves into the body when open so it stays above it. */
function LaneRow({ ticket, now }: { ticket: Ticket; now: number }) {
  const open = read(openLanesAtom)[ticket.id] ?? false
  const profile = profileLine(ticket.profile)
  return (
    <Stack gap="xs">
      <Row gap="sm" align="start" wrap>
        <Box grow width="0%" minWidth={180}>
          <Collapsible title={`#${ticket.number} ${ticket.title}`} open={open} onChange={(o) => update(openLanesAtom, (m) => ({ ...m, [ticket.id]: o }))}>
            <Stack gap="sm">
              <LaneFacts ticket={ticket} now={now} />
              {profile && <KeyValue items={[{ label: 'Profile', value: profile }]} />}
              {ticket.hasSession && <LaneLink ticketId={ticket.id} place="lanes" />}
            </Stack>
          </Collapsible>
        </Box>
        {/* shortcut: at 220 the Badge wraps onto its own line under the title (under the body when open), not beside the time on line 2; fine once a host Collapsible takes a trailing slot. */}
        <Box paddingY="sm">
          <Badge tone={stateTone(ticket.state)}>{ticket.state}</Badge>
        </Box>
      </Row>
      {/* shortcut: a Collapsible description is plain text, so line 2 (tone, PR Link) sits under the row, not under the title text. */}
      {!open && <LaneFacts ticket={ticket} now={now} />}
    </Stack>
  )
}

const groupLine = (e: Epic) => `#${numberOf(e.id)} · ${e.counts.merged} of ${e.counts.total} merged`

export function LanesTab({ epics, lanes, now }: { epics: Epic[]; lanes: Lanes; now: number }) {
  return (
    <Stack gap="md">
      <Text muted size="xs">{lanesInUse(lanes)}</Text>
      {epics.map((epic) => {
        const { cards, queued } = lanesOf(epic)
        return (
          <Stack key={epic.id} gap="sm">
            <Text muted size="xs">{groupLine(epic)}</Text>
            {cards.map((t) => <LaneRow key={t.id} ticket={t} now={now} />)}
            {queued.map((t) => (
              <Row key={t.id} gap="sm" align="center" wrap>
                <Badge tone="neutral">Queued</Badge>
                <Text size="xs" muted>
                  <Link href={t.url}>{`#${t.number}`}</Link> starts when a lane is free
                </Text>
              </Row>
            ))}
          </Stack>
        )
      })}
    </Stack>
  )
}
