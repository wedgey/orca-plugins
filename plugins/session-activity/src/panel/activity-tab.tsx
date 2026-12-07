import { Badge, Link, List, ListItem, RelativeTime, Row, Text } from 'orca'
import { isRunEvent, type ActivityEvent, type Model } from '../model/types'
import { eventLine, numberOf } from './shell-derive'

/** shortcut: the node cap is 5000, so only the newest 50 draw; paging comes if the log gets long. */
const ACTIVITY_MAX = 50

/** Newest first: line 1 the event in words, line 2 "<time> · #<epic>". */
export function ActivityTab({ model }: { model: Model }) {
  const state = new Map(model.epics.flatMap((e) => e.tickets.map((t) => [t.id, t.state] as const)))
  // Run events draw with the run cards (next PR); until then this tab keeps the epics' lines only.
  const events = model.activity.filter((e): e is ActivityEvent => !isRunEvent(e)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, ACTIVITY_MAX)
  return (
    <List>
      {events.map((ev, i) => (
        <ListItem key={`${ev.at}-${ev.type}-${ev.ticketId ?? ev.epicId}-${i}`} title={eventLine(ev)}>
          <Row gap="xs" align="center">
            <RelativeTime at={Date.parse(ev.at)} muted />
            <Text muted size="xs">·</Text>
            <Link href={model.epics.find((e) => e.id === ev.epicId)?.url}>{`#${numberOf(ev.epicId)}`}</Link>
            {ev.type === 'Needs you' && ev.ticketId && state.get(ev.ticketId) === 'Needs you' && <Badge tone="warning">Needs you</Badge>}
          </Row>
        </ListItem>
      ))}
    </List>
  )
}
