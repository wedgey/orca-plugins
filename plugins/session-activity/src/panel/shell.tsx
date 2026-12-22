import { Badge, Button, Callout, Collapsible, Heading, Link, Progress, Row, Spinner, Stack, Tab, Tabs, Text, plugin, read, set, update } from 'orca'
import { labelOf } from '../model/label'
import { shortName } from '../model/run-order'
import type { Epic, Model, Run, Ticket } from '../model/types'
import type { StartEpicProps } from './seams'
import { EpicEnd, ReadError, WorkReadError } from './epic-end'
import { StartEpic } from './start-epic'
import { formAtom } from './start-epic/state'
import { TicketRow } from './ticket-row'
import { ActivityTab } from './activity-tab'
import { SessionLink } from './lane-link'
import { LanesTab } from './lanes-tab'
import { RunList, goToRun, runView } from './run-card'
import { AgentText, WorkList } from './work'
import { closedLine, groupTickets, waitingLine, workingCount } from './work/derive'
import { ago, askedLine, callouts, clamp, epicTitle, finishedLast, foldedAsks, foldedTitle, openTitle, sourceName, totals, trackerName } from './shell-derive'
import { modelAtom, openClosedAtom, openEpicsAtom, openTicketsAtom, startOpenAtom, tabAtom } from './shell-state'
import { WebLink } from './web-link'

const isFirstLoad = (e: Epic) => e.lastReadAt === null && e.tickets.length === 0
const mergedLine = (e: Epic) => `${e.counts.merged} of ${e.counts.total} merged`
const lanesLine = (e: Epic) => `${e.counts.activeLanes} of ${e.counts.cap} lanes active`
const percent = (e: Epic) => (e.counts.total ? Math.round((100 * e.counts.merged) / e.counts.total) : 0)
const loading = (e: Epic) => <Spinner label={`Loading ${labelOf(e.id)} from ${trackerName(e)}…`} />

/** Opens the epic's group and the ticket's row on the Tickets tab. Atoms have no scroll, so it stops there. */
function goTo(epic: Epic, ticket: Ticket) {
  set(tabAtom, 'tickets')
  update(openEpicsAtom, (m) => ({ ...m, [epic.id]: true }))
  update(openTicketsAtom, (m) => ({ ...m, [ticket.id]: true }))
}

function GoTo({ epic, ticket, button, label }: { epic: Epic; ticket: Ticket; button: boolean; label: string }) {
  return button ? (
    <Button size="xs" variant="outline" onPress={() => goTo(epic, ticket)}>{label}</Button>
  ) : (
    <Row><Link onPress={() => goTo(epic, ticket)}>{label}</Link></Row>
  )
}

function Alerts({ epics, now }: { epics: Epic[]; now: number }) {
  const many = epics.length > 1
  const { asks, failed } = callouts(epics)
  const where = (e: Epic) => (many ? ` · in ${labelOf(e.id)}` : '')
  return (
    <Stack gap="sm">
      {asks.map(({ epic, ticket }) => (
        <Callout key={ticket.id} tone="warning" icon="warning" title={many ? `${labelOf(ticket.id)} ${ticket.title}${where(epic)}` : `${labelOf(ticket.id)} needs you`}>
          <Stack gap="xs">
            {many && <Text muted size="xs">{askedLine(ticket, now) ?? ''}</Text>}
            {many && <Text size="xs">{clamp(ticket.question?.text ?? '')}</Text>}
            <GoTo epic={epic} ticket={ticket} button={many} label="Reply" />
          </Stack>
        </Callout>
      ))}
      {failed.map(({ epic, ticket }) => (
        <Callout key={ticket.id} tone="danger" icon="error" title={`${labelOf(ticket.id)} failed${where(epic)}`}>
          <GoTo epic={epic} ticket={ticket} button={false} label="See why" />
        </Callout>
      ))}
    </Stack>
  )
}

/** An epic's tickets: what moves now on top, then what waits, and the finished ones folded. */
function Tickets({ epic, now }: { epic: Epic; now: number }) {
  const openTickets = read(openTicketsAtom)
  const { active, waiting, closed } = groupTickets(epic.tickets)
  const rows = (tickets: Ticket[]) =>
    tickets.map((t) => (
      <TicketRow key={t.id} ticket={t} epic={epic} now={now} open={openTickets[t.id] ?? false} onOpenChange={(o) => update(openTicketsAtom, (m) => ({ ...m, [t.id]: o }))} />
    ))
  const openClosed = read(openClosedAtom)[epic.id] ?? active.length + waiting.length === 0
  return (
    <Stack gap="sm">
      {active.length > 0 && <Text muted size="xs">{`In progress · ${active.length}`}</Text>}
      {rows(active)}
      {waiting.length > 0 && <Text muted size="xs">{waitingLine(waiting)}</Text>}
      {rows(waiting)}
      {closed.length > 0 && (
        <Collapsible title={closedLine(closed)} open={openClosed} onChange={(o) => update(openClosedAtom, (m) => ({ ...m, [epic.id]: o }))}>
          <Stack gap="sm">{rows(closed)}</Stack>
        </Collapsible>
      )}
    </Stack>
  )
}

/** The agent of the epic's own session: a line, or its question and the way to it when it waits for you. */
function Orchestrator({ epic, now }: { epic: Epic; now: number }) {
  const own = read(modelAtom)?.workspaces.find((w) => w.shownIn === epic.id)
  const agent = own?.agent
  if (!own || agent?.state !== 'Needs you') return <AgentText agent={agent} now={now} who={epic.hasOrchestrator ? 'Orchestrator' : "The epic's session"} />
  return (
    <Callout tone="warning" icon="warning" title={epic.hasOrchestrator ? 'The orchestrator needs you' : "The epic's session needs you"}>
      <Stack gap="xs">
        {agent.message && <Text size="xs">{agent.message}</Text>}
        <SessionLink input={{ kind: 'workspace', workspaceId: own.id }} place="orchestrator" label="Open session" />
      </Stack>
    </Callout>
  )
}

function Group({ epic, index, now }: { epic: Epic; index: number; now: number }) {
  const open = read(openEpicsAtom)[epic.id] ?? index === 0
  return (
    <Collapsible title={open ? openTitle(epic) : foldedTitle(epic)} description={epic.end === 'running' ? `${mergedLine(epic)} · ${lanesLine(epic)}` : mergedLine(epic)} open={open} onChange={(o) => update(openEpicsAtom, (m) => ({ ...m, [epic.id]: o }))}>
      {isFirstLoad(epic) ? loading(epic) : (
        <Stack gap="sm">
          {epic.title !== epic.id && <Text weight="medium">{epic.title}</Text>}
          <EpicEnd epic={epic} />
          <Progress label={mergedLine(epic)} value={percent(epic)} />
          <Orchestrator epic={epic} now={now} />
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

function useStart(epics: Epic[]): Omit<StartEpicProps, 'placement'> {
  return { runningEpicIds: epics.map((e) => e.id), open: read(startOpenAtom), onOpenChange: (o) => set(startOpenAtom, o) }
}

/** The header's Start hides while the form is open, so its own Start is the only one (§10b.4). */
const StartButton = ({ start }: { start: Omit<StartEpicProps, 'placement'> }) => (start.open || read(formAtom).open ? null : <StartEpic {...start} placement="button" />)

/** "1 needs you" counts the asks no open row or card shows; "1 failed" counts every failure. */
function Badges({ epics, runs = [] }: { epics: Epic[]; runs?: Run[] }) {
  const { isOpen } = runView(runs, epics)
  const folded = foldedAsks(epics, read(openTicketsAtom), read(openEpicsAtom), read(tabAtom) === 'tickets') + runs.filter((r) => r.state === 'Needs you' && !isOpen(r)).length
  // Sessions no ticket or run state speaks for: an orchestrator in a folded group, or a folded run's.
  const tickets = read(tabAtom) === 'tickets'
  const openEpics = read(openEpicsAtom)
  const waiting = (read(modelAtom)?.workspaces ?? []).filter(
    (w) =>
      w.agent?.state === 'Needs you' &&
      (runs.some((r) => r.id === w.shownIn && r.state !== 'Needs you' && !isOpen(r)) || (epics.length > 1 && epics.some((e, i) => e.id === w.shownIn && !(tickets && (openEpics[e.id] ?? i === 0)))))
  ).length
  const asks = folded + waiting
  const working = workingCount(read(modelAtom)?.workspaces ?? [])
  const failed = totals(epics).failed + runs.filter((r) => r.state === 'Failed').length
  return (
    <>
      {asks > 0 && <Badge tone="warning">{`${asks} needs you`}</Badge>}
      {failed > 0 && <Badge tone="danger">{`${failed} failed`}</Badge>}
      {working > 0 && <Badge tone="accent">{`${working} working`}</Badge>}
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
        <StartButton start={start} />
      </Stack>
    )
  }
  return (
    <Stack gap="sm">
      <Heading level={3}>{epicTitle(one)}</Heading>
      <Row><WebLink href={one.url}>{`${labelOf(one.id)} on ${trackerName(one)}`}</WebLink></Row>
      {!isFirstLoad(one) && <Progress label={mergedLine(one)} value={percent(one)} />}
      {!isFirstLoad(one) && (
        <Row gap="sm" align="center" wrap>
          <Badges epics={epics} />
          <Text muted size="xs">{lanesLine(one)}</Text>
          <StartButton start={start} />
        </Row>
      )}
      {!isFirstLoad(one) && <Orchestrator epic={one} now={Date.now()} />}
    </Stack>
  )
}

/** No epic or run: the workspace's own work, or the empty Activity view. The toggle hides while the form is open, so its Cancel closes it, and so does the empty line (§12). */
function Plain({ start, model, now }: { start: Omit<StartEpicProps, 'placement'>; model: Model; now: number }) {
  const formOpen = start.open || read(formAtom).open
  return (
    <Stack gap="md">
      <Row gap="sm" align="center" wrap>
        <Heading level={3}>Activity</Heading>
        <Badges epics={[]} />
        <StartButton start={start} />
      </Row>
      <StartEpic {...start} placement="form" />
      <WorkReadError model={model} now={now} />
      <WorkList workspaces={model.workspaces} now={now} />
      {!formOpen && !model.workspaces.length && !model.workspacesError && <Text muted>No activity yet. Press Start to run an epic, an issue or a task.</Text>}
    </Stack>
  )
}

/** A folded run that needs you or failed gets the epic's kind of Callout on top; its Link opens the card. */
function RunAlerts({ runs, epics }: { runs: Run[]; epics: Epic[] }) {
  const { isOpen } = runView(runs, epics)
  const folded = runs.filter((r) => !isOpen(r))
  return (
    <>
      {folded.filter((r) => r.state === 'Needs you').map((r) => (
        <Callout key={r.id} tone="warning" icon="warning" title={`${shortName(r)} needs you`}>
          <Row><Link onPress={() => goToRun(r)}>Reply</Link></Row>
        </Callout>
      ))}
      {folded.filter((r) => r.state === 'Failed').map((r) => (
        <Callout key={r.id} tone="danger" icon="error" title={`${shortName(r)} failed`}>
          <Row><Link onPress={() => goToRun(r)}>See why</Link></Row>
        </Callout>
      ))}
    </>
  )
}

/** Every run's read failed: one Callout under the header, and the cards keep their data (§11b). */
function RunsReadError({ runs, now }: { runs: Run[]; now: number }) {
  if (!runs.every((r) => r.readError)) return null
  const reads = runs.map((r) => r.lastReadAt).filter((t): t is string => t !== null).sort()
  const source = sourceName(runs[0].readError?.source)
  return (
    <Callout tone="warning" icon="warning" title={`Couldn't reach ${source}.${reads.length ? ` Showing data from ${ago(reads[0], now)} ago.` : ''}`}>
      <Button size="xs" variant="outline" onPress={() => void plugin.request('epics.refresh', {}).then((m) => set(modelAtom, m), () => undefined)}>Try again</Button>
    </Callout>
  )
}

/** The epic's part under the run cards (U4): its head when there is one epic, then the tabs. */
function EpicTabs({ epics, model, now }: { epics: Epic[]; model: Model; now: number }) {
  const tab = read(tabAtom)
  const [one] = epics
  return (
    <Stack gap="md">
      {epics.length === 1 && (
        <Stack gap="sm">
          <Heading level={3}>{epicTitle(one)}</Heading>
          <Row><WebLink href={one.url}>{`${labelOf(one.id)} on ${trackerName(one)}`}</WebLink></Row>
          {isFirstLoad(one) ? loading(one) : <Progress label={mergedLine(one)} value={percent(one)} />}
          {!isFirstLoad(one) && <Text muted size="xs">{lanesLine(one)}</Text>}
          {!isFirstLoad(one) && <Orchestrator epic={one} now={now} />}
          <ReadError epics={epics} now={now} />
          <EpicEnd epic={one} />
        </Stack>
      )}
      {epics.length > 1 && <ReadError epics={epics} now={now} />}
      <Tabs label="Panel" value={tab} onChange={(v) => set(tabAtom, v)}>
        <Tab value="tickets" label="Tickets" />
        <Tab value="lanes" label="Lanes" />
        <Tab value="activity" label="Activity" />
      </Tabs>
      {tab === 'tickets' && <TicketsTab epics={epics} now={now} />}
      {tab === 'lanes' && <LanesTab epics={epics} runs={model.runs} lanes={model.lanes} now={now} />}
      {tab === 'activity' && <ActivityTab model={model} />}
    </Stack>
  )
}

/** Runs beside the epics (U4): "Activity" and Start, the callouts, the run cards, then the epics' tabs. */
function WithRuns({ model, epics, now }: { model: Model; epics: Epic[]; now: number }) {
  const start = useStart(epics)
  return (
    <Stack gap="md">
      <Row gap="sm" align="center" wrap>
        <Heading level={3}>Activity</Heading>
        <Badges epics={epics} runs={model.runs} />
        <StartButton start={start} />
      </Row>
      <RunsReadError runs={model.runs} now={now} />
      <StartEpic {...start} placement="form" />
      <Stack gap="sm">
        <Alerts epics={epics} now={now} />
        <RunAlerts runs={model.runs} epics={epics} />
      </Stack>
      <RunList runs={model.runs} epics={epics} now={now} allFail={model.runs.every((r) => r.readError)} />
      <WorkReadError model={model} now={now} />
      <WorkList workspaces={model.workspaces} now={now} />
      {epics.length > 0 && <EpicTabs epics={epics} model={model} now={now} />}
    </Stack>
  )
}

export function Shell() {
  const model = read(modelAtom)
  const tab = read(tabAtom)
  const start = useStart(model?.epics ?? [])
  const now = Date.now()
  if (!model) return <Spinner label="Loading" labelHidden />
  if (model.epics.length === 0 && model.runs.length === 0) return <Plain start={start} model={model} now={now} />
  // The worker lists the newest start first; groups and failures read in start order.
  const epics = finishedLast([...model.epics].sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? '')))
  if (model.runs.length > 0) return <WithRuns model={model} epics={epics} now={now} />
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
      <WorkReadError model={model} now={now} />
      <WorkList workspaces={model.workspaces} now={now} />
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
      {tab === 'lanes' && <LanesTab epics={epics} lanes={model.lanes} now={now} />}
      {tab === 'activity' && <ActivityTab model={model} />}
    </Stack>
  )
}
