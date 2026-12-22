import { Badge, Box, Collapsible, KeyValue, Row, Stack, Text, read, update } from 'orca'
import type { PluginRequests } from 'orca'
import { shortName } from '../model/run-order'
import type { Epic, Lanes, LaneState, Profile, PullRequest, Run } from '../model/types'
import { SessionLink } from './lane-link'
import { PrParts } from './pr-parts'
import { laneName, plural } from './run-card/derive'
import { labelOf } from '../model/label'
import { laneLine, lanesInUse, lanesOf, profileLine, stateTone } from './shell-derive'
import { openLanesAtom } from './shell-state'
import { WebLink } from './web-link'

/** What a lane row reads, from an epic ticket or a run's lane. */
type LaneView = { key: string; title: string; openTitle: string; full: string; state: LaneState; profile: Profile | null; prs: PullRequest[]; lastActivityAt: string | null; session: PluginRequests['session.open']['input'] | null }

/** Line 2: last activity (warning once stuck) and the lane's PR with its checks. */
function LaneFacts({ lane, now }: { lane: LaneView; now: number }) {
  const line = laneLine(lane, now)
  const pr = lane.prs.find((p) => p.state === 'Open' || p.state === 'Draft')
  if (!line && !pr) return null
  return (
    <Row gap="sm" align="center" wrap>
      {line && <Text size="xs" muted={!line.tone} tone={line.tone}>{line.text}</Text>}
      {pr && <PrParts pr={pr} checksOnly />}
    </Row>
  )
}

/** A lane row: title and Badge, line 2, and on open the profile and Open lane session. Line 2 moves into the body when open so it stays above it. */
function LaneRow({ lane, now }: { lane: LaneView; now: number }) {
  const open = read(openLanesAtom)[lane.key] ?? false
  const profile = profileLine(lane.profile)
  return (
    <Stack gap="xs">
      <Row gap="sm" align="start" wrap>
        <Box grow width="0%" minWidth={180}>
          <Collapsible title={open ? lane.openTitle : lane.title} open={open} onChange={(o) => update(openLanesAtom, (m) => ({ ...m, [lane.key]: o }))}>
            <Stack gap="sm">
              <Text weight="medium">{lane.full}</Text>
              <LaneFacts lane={lane} now={now} />
              {profile && <KeyValue items={[{ label: 'Profile', value: profile }]} />}
              {lane.session && <SessionLink input={lane.session} place="lanes" label="Open lane session" />}
            </Stack>
          </Collapsible>
        </Box>
        {/* shortcut: at 220 the Badge wraps onto its own line under the title (under the body when open), not beside the time on line 2; fine once a host Collapsible takes a trailing slot. */}
        <Box paddingY="sm">
          <Badge tone={stateTone(lane.state)}>{lane.state}</Badge>
        </Box>
      </Row>
      {/* shortcut: a Collapsible description is plain text, so line 2 (tone, PR Link) sits under the row, not under the title text. */}
      {!open && <LaneFacts lane={lane} now={now} />}
    </Stack>
  )
}

const groupLine = (e: Epic) => `${labelOf(e.id)} · ${e.counts.merged} of ${e.counts.total} merged`

/** Every lane under the one cap: each epic's, then each split run's ("#1171 · 2 lanes"). */
export function LanesTab({ epics, runs = [], lanes, now }: { epics: Epic[]; runs?: Run[]; lanes: Lanes; now: number }) {
  return (
    <Stack gap="md">
      <Text muted size="xs">{lanesInUse(lanes)}</Text>
      {epics.map((epic) => {
        const { cards, queued } = lanesOf(epic)
        return (
          <Stack key={epic.id} gap="sm">
            <Text muted size="xs">{groupLine(epic)}</Text>
            {cards.map((t) => (
              <LaneRow key={t.id} lane={{ ...t, key: t.id, title: `${labelOf(t.id)} ${t.title}`, openTitle: labelOf(t.id), full: t.title, session: t.hasSession ? { kind: 'lane', ticketId: t.id } : null }} now={now} />
            ))}
            {queued.map((t) => (
              <Row key={t.id} gap="sm" align="center" wrap>
                <Badge tone="neutral">Queued</Badge>
                <WebLink href={t.url}>{labelOf(t.id)}</WebLink>
                <Text size="xs" muted>starts when a lane is free</Text>
              </Row>
            ))}
          </Stack>
        )
      })}
      {runs.filter((r) => r.lanes.length > 0).map((run) => (
        <Stack key={run.id} gap="sm">
          <Text muted size="xs">{`${shortName(run)} · ${plural(run.lanes.length, 'lane')}`}</Text>
          {run.lanes.map((l) => (
            <LaneRow key={l.id} lane={{ ...l, key: `${run.id}:${l.id}`, title: laneName(run, l), openTitle: run.kind === 'issue' ? `#${run.number}` : 'Lane', full: l.title, session: l.hasSession ? { kind: 'lane', runId: run.id, laneId: l.id } : null }} now={now} />
          ))}
        </Stack>
      ))}
    </Stack>
  )
}
