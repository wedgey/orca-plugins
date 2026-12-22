import { Badge, List, ListItem, RelativeTime, Row, Text } from 'orca'
import { shortName } from '../model/run-order'
import { isRunEvent, type Model } from '../model/types'
import { labelOf } from '../model/label'
import { eventLine, numberOf, runEventLine } from './shell-derive'
import { WebLink } from './web-link'

/** shortcut: the node cap is 5000, so only the newest 50 draw; paging comes if the log gets long. */
const ACTIVITY_MAX = 50

/** Newest first: line 1 the event in words, line 2 "<time> · #<epic>" or "<time> · <run>". */
export function ActivityTab({ model }: { model: Model }) {
  const state = new Map<string, string>([...model.epics.flatMap((e) => e.tickets.map((t) => [t.id, t.state] as const)), ...model.runs.map((r) => [r.id, r.state] as const)])
  const runs = new Map(model.runs.map((r) => [r.id, r]))
  const events = [...model.activity].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, ACTIVITY_MAX)
  return (
    <List>
      {events.map((ev, i) => {
        const run = isRunEvent(ev) ? runs.get(ev.runId) : undefined
        // The worker drops a removed run's events; an id with no run still reads as its number.
        const name = isRunEvent(ev) ? (run ? shortName(run) : ev.runId.startsWith('task:') ? 'task' : `#${numberOf(ev.runId)}`) : labelOf(ev.epicId)
        const href = isRunEvent(ev) ? (run?.url ?? undefined) : model.epics.find((e) => e.id === ev.epicId)?.url
        const who = isRunEvent(ev) ? ev.runId : ev.ticketId
        return (
          <ListItem key={`${ev.at}-${ev.type}-${who ?? (isRunEvent(ev) ? '' : ev.epicId)}-${i}`} title={isRunEvent(ev) ? runEventLine(ev) : eventLine(ev)}>
            <Row gap="xs" align="center">
              <RelativeTime at={Date.parse(ev.at)} muted />
              <Text muted size="xs">·</Text>
              {href ? <WebLink href={href}>{name}</WebLink> : <Text muted size="xs">{name}</Text>}
              {ev.type === 'Needs you' && who && state.get(who) === 'Needs you' && <Badge tone="warning">Needs you</Badge>}
            </Row>
          </ListItem>
        )
      })}
    </List>
  )
}
