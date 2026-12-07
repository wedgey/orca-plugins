import { Badge, Button, Callout, Card, Collapsible, Heading, Link, List, ListItem, Progress, RelativeTime, Row, Separator, Spinner, Stack, Tab, Tabs, Text, plugin, read, set, update } from 'orca'
import { isRunEvent, type ActivityEvent, type Epic, type Model, type Ticket } from '../model/types'
import type { StartEpicProps } from './seams'
import { EpicEnd, ReadError } from './epic-end'
import { LaneLink } from './lane-link'
import { StartEpic } from './start-epic'
import { formAtom } from './start-epic/state'
import { TicketRow } from './ticket-row'
import { askedLine, callouts, clamp, epicTitle, eventLine, finishedLast, foldedTitle, lanesOf, laneStateLine, numberOf, profileLine, stateTone, totals } from './shell-derive'
import { modelAtom, openEpicsAtom, openTicketsAtom, startOpenAtom, tabAtom } from './shell-state'

const isFirstLoad = (e: Epic) => e.lastReadAt === null && e.tickets.length === 0
const mergedLine = (e: Epic) => `${e.counts.merged} of ${e.counts.total} merged`
const lanesLine = (e: Epic) => `${e.counts.activeLanes} of ${e.counts.cap} lanes active`
const percent = (e: Epic) => (e.counts.total ? Math.round((100 * e.counts.merged) / e.counts.total) : 0)
const loading = (e: Epic) => <Spinner label={`Loading #${numberOf(e.id)} from GitHub…`} />

/** Opens the epic's group and the ticket's row on the Tickets tab. Atoms have no scroll, so it stops there. */
function goTo(epic: Epic, ticket: Ticket) {
  set(tabAtom, 'tickets')
  update(openEpicsAtom, (m) => ({ ...m, [epic.id]: true }))
  update(openTicketsAtom, (m) => ({ ...m, [ticket.id]: true }))
}

function GoTo({ epic, ticket, button }: { epic: Epic; ticket: Ticket; button: boolean }) {
  const label = `Go to #${ticket.number}`
  return button ? (
    <Button size="xs" variant="outline" onPress={() => goTo(epic, ticket)}>{label}</Button>
  ) : (
    <Row><Link onPress={() => goTo(epic, ticket)}>{label}</Link></Row>
  )
}

function Alerts({ epics, now }: { epics: Epic[]; now: number }) {
  const many = epics.length > 1
  const { asks, failed } = callouts(epics)
  const where = (e: Epic) => (many ? ` · in #${numberOf(e.id)}` : '')
  return (
    <Stack gap="sm">
      {asks.map(({ epic, ticket }) => (
        <Callout key={ticket.id} tone="warning" icon="warning" title={many ? `#${ticket.number} ${ticket.title}${where(epic)}` : `#${ticket.number} needs you`}>
          <Stack gap="xs">
            {many && <Text muted size="xs">{askedLine(ticket, now) ?? ''}</Text>}
            {many && <Text size="xs">{clamp(ticket.question?.text ?? '')}</Text>}
            <GoTo epic={epic} ticket={ticket} button={many} />
          </Stack>
        </Callout>
      ))}
      {failed.map(({ epic, ticket }) => (
        <Callout key={ticket.id} tone="danger" icon="error" title={`#${ticket.number} failed${where(epic)}`}>
          <GoTo epic={epic} ticket={ticket} button={false} />
        </Callout>
      ))}
    </Stack>
  )
}

function Tickets({ epic, now }: { epic: Epic; now: number }) {
  const openTickets = read(openTicketsAtom)
  return (
    <Stack gap="sm">
      {[...epic.tickets].sort((a, b) => a.number - b.number).map((t) => (
        <TicketRow key={t.id} ticket={t} epic={epic} now={now} open={openTickets[t.id] ?? false} onOpenChange={(o) => update(openTicketsAtom, (m) => ({ ...m, [t.id]: o }))} />
      ))}
    </Stack>
  )
}

function Group({ epic, index, now }: { epic: Epic; index: number; now: number }) {
  const open = read(openEpicsAtom)[epic.id] ?? index === 0
  return (
    <Collapsible title={foldedTitle(epic)} description={epic.end === 'running' ? `${mergedLine(epic)} · ${lanesLine(epic)}` : mergedLine(epic)} open={open} onChange={(o) => update(openEpicsAtom, (m) => ({ ...m, [epic.id]: o }))}>
      {isFirstLoad(epic) ? loading(epic) : (
        <Stack gap="sm">
          <EpicEnd epic={epic} />
          <Progress label={mergedLine(epic)} value={percent(epic)} />
          <Tickets epic={epic} now={now} />
        </Stack>
      )}
    </Collapsible>
  )
}

function TicketsTab({ epics, now }: { epics: Epic[]; now: number }) {
  if (epics.length === 1) return <Tickets epic={epics[0]} now={now} />
  return (
    <Stack gap="sm">
      {epics.map((e, i) => <Group key={e.id} epic={e} index={i} now={now} />)}
    </Stack>
  )
}

function LanesTab({ epics, now }: { epics: Epic[]; now: number }) {
  return (
    <Stack gap="md">
      {epics.map((epic, i) => {
        const { cards, queued } = lanesOf(epic)
        return (
          <Stack key={epic.id} gap="sm">
            {i > 0 && <Separator />}
            <Text weight="semibold">{foldedTitle(epic)}</Text>
            <Text muted size="xs">{epic.end === 'running' ? `${mergedLine(epic)} · ${lanesLine(epic)}` : mergedLine(epic)}</Text>
            {cards.map((t) => (
              <Card key={t.id} title={`#${t.number} ${t.title}`} description={profileLine(t.profile)}>
                <Stack gap="xs">
                  <Row gap="sm" align="center" wrap>
                    <Badge tone={stateTone(t.state)}>{t.state}</Badge>
                    <Text muted size="xs">{laneStateLine(t, now) ?? ''}</Text>
                  </Row>
                  <Row gap="md" wrap>
                    <Link href={t.url}>{`#${t.number} on GitHub`}</Link>
                    {t.hasSession && <LaneLink ticketId={t.id} place="lanes" />}
                  </Row>
                </Stack>
              </Card>
            ))}
            {queued.map((t) => (
              <Row key={t.id} gap="sm" align="center" wrap>
                <Badge tone="neutral">Queued</Badge>
                <Link href={t.url}>{`#${t.number}`}</Link>
                <Text muted size="xs">starts when a lane is free</Text>
              </Row>
            ))}
          </Stack>
        )
      })}
    </Stack>
  )
}

/** shortcut: the node cap is 5000, so only the newest 50 draw; paging comes if the log gets long. */
const ACTIVITY_MAX = 50

function ActivityTab({ model }: { model: Model }) {
  const byId = new Map(model.epics.flatMap((e) => e.tickets.map((t) => [t.id, t] as const)))
  // Run events draw in the run cards' Activity tab (next ticket); until then the tab keeps the epics' lines only.
  const events = model.activity.filter((e): e is ActivityEvent => !isRunEvent(e)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, ACTIVITY_MAX)
  return (
    <List label="Newest first">
      {events.map((ev, i) => {
        const t = ev.ticketId ? byId.get(ev.ticketId) : undefined
        const line = eventLine(ev)
        return (
          <ListItem key={`${ev.at}-${ev.type}-${ev.ticketId ?? ev.epicId}-${i}`} icon={line.icon} title={line.title}>
            <Row gap="sm" align="center" wrap>
              {t && <Link href={t.url}>{`#${t.number}`}</Link>}
              {line.pr && <Link href={line.pr.url}>{`PR #${line.pr.number}`}</Link>}
              <Link href={model.epics.find((e) => e.id === ev.epicId)?.url}>{`#${numberOf(ev.epicId)}`}</Link>
              <RelativeTime at={Date.parse(ev.at)} muted />
              {ev.type === 'Needs you' && t?.state === 'Needs you' && <Badge tone="warning">Needs you</Badge>}
            </Row>
          </ListItem>
        )
      })}
    </List>
  )
}

function useStart(epics: Epic[]): Omit<StartEpicProps, 'placement'> {
  return { runningEpicIds: epics.map((e) => e.id), open: read(startOpenAtom), onOpenChange: (o) => set(startOpenAtom, o) }
}

function Badges({ epics }: { epics: Epic[] }) {
  const sum = totals(epics)
  return (
    <>
      {sum.needsYou > 0 && <Badge tone="warning">{`${sum.needsYou} needs you`}</Badge>}
      {sum.failed > 0 && <Badge tone="danger">{`${sum.failed} failed`}</Badge>}
    </>
  )
}

function Header({ epics }: { epics: Epic[] }) {
  const start = useStart(epics)
  const [one] = epics
  if (epics.length > 1) {
    return (
      <Stack gap="sm">
        <Row gap="sm" align="center" wrap>
          <Heading level={3}>{`${epics.length} epics`}</Heading>
          <Badges epics={epics} />
        </Row>
        <StartEpic {...start} placement="button" />
      </Stack>
    )
  }
  return (
    <Stack gap="sm">
      <Heading level={3}>{epicTitle(one)}</Heading>
      <Row><Link href={one.url}>{`#${numberOf(one.id)} on GitHub`}</Link></Row>
      {!isFirstLoad(one) && <Progress label={mergedLine(one)} value={percent(one)} />}
      {!isFirstLoad(one) && (
        <Row gap="sm" align="center" wrap>
          <Badges epics={epics} />
          <Text muted size="xs">{lanesLine(one)}</Text>
          <StartEpic {...start} placement="button" />
        </Row>
      )}
    </Stack>
  )
}

/** No epic runs: the empty Activity view. The toggle hides while the form is open, so its Cancel closes it. */
function Empty({ start }: { start: Omit<StartEpicProps, 'placement'> }) {
  return (
    <Stack gap="md">
      <Row gap="sm" align="center" wrap>
        <Heading level={3}>Activity</Heading>
        {!start.open && !read(formAtom).open && <StartEpic {...start} placement="button" />}
      </Row>
      <StartEpic {...start} placement="form" />
      <Text muted>No activity yet. Start an epic to see its tickets here.</Text>
    </Stack>
  )
}

export function Shell() {
  const model = read(modelAtom)
  const tab = read(tabAtom)
  const start = useStart(model?.epics ?? [])
  const now = Date.now()
  if (!model) return <Spinner label="Loading" labelHidden />
  if (model.epics.length === 0) return <Empty start={start} />
  // The worker lists the newest start first; groups and failures read in start order.
  const epics = finishedLast([...model.epics].sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? '')))
  if (epics.length === 1 && isFirstLoad(epics[0])) {
    return (
      <Stack gap="md">
        <Header epics={epics} />
        {loading(epics[0])}
      </Stack>
    )
  }
  return (
    <Stack gap="md">
      <Header epics={epics} />
      <ReadError epics={epics} now={now} />
      {epics.length === 1 && <EpicEnd epic={epics[0]} />}
      <StartEpic {...start} placement="form" />
      <Tabs label="Panel" value={tab} onChange={(v) => set(tabAtom, v)}>
        <Tab value="tickets" label="Tickets" />
        <Tab value="lanes" label="Lanes" />
        <Tab value="activity" label="Activity" />
      </Tabs>
      {tab === 'tickets' && (
        <Stack gap="md">
          <Alerts epics={epics} now={now} />
          <TicketsTab epics={epics} now={now} />
        </Stack>
      )}
      {tab === 'lanes' && <LanesTab epics={epics} now={now} />}
      {tab === 'activity' && <ActivityTab model={model} />}
    </Stack>
  )
}
