import { Badge, Box, Button, atom, Callout, Collapsible, KeyValue, Link, List, ListItem, Progress, Row, Skeleton, Stack, Text, Textarea, plugin, read, set, update } from 'orca'
import { shortName } from '../model/run-order'
import type { Epic, Run } from '../model/types'
import { SessionLink } from './lane-link'
import { PrParts } from './pr-parts'
import { draft, send } from './reply-box'
import { currentOf, modeOf } from './reply-box/derive'
import { repliesAtom } from './reply-box/state'
import { ageLine, badgeOf, foldOf, staleLine, laneName, plural, calloutOf, detailsOf, foldedLine, isLoading, moreLine, nowLine, openRunId, outcomeOf, progressOf, removable, sortRuns, stepNote, title } from './run-card/derive'
import { stateTone, titleCut } from './shell-derive'
import { AgentText } from './work'
import { modelAtom, moreRunsAtom, openRunsAtom, openStepsAtom } from './shell-state'

/** Runs drawn before "+N more run"; U4 draws two. */
export const RUNS_SHOWN = 2

const settle = (p: Promise<unknown>) => p.catch(() => undefined)
/** Why the last Remove from panel failed, by run id; not persisted. */
const removeErrorAtom = atom<Record<string, string>>({})
const removeError = (id: string, reason: string | null) => update(removeErrorAtom, ({ [id]: _, ...rest }) => (reason === null ? rest : { ...rest, [id]: reason }))
const remove = (run: Run) =>
  plugin.request('run.remove', { runId: run.id }).then(
    () => (removeError(run.id, null), settle(plugin.request('epics.get', {}).then((m) => set(modelAtom, m)))),
    (e: unknown) => removeError(run.id, `Couldn't remove it from the panel: ${e instanceof Error ? e.message : String(e)}`)
  )
const fold = (run: Run, open: boolean) => update(openRunsAtom, (m) => ({ ...m, [run.id]: { open, state: run.state, askedAt: run.question?.askedAt ?? null } }))
const refresh = () => settle(plugin.request('epics.refresh', {}).then((m) => set(modelAtom, m)))

const OpenSession = ({ run }: { run: Run }) => (run.hasSession ? <SessionLink input={{ kind: 'run', runId: run.id }} place="run" label="Open session" /> : null)

/** The reply box inside a Needs-you Callout: the box, Send reply and Open session. */
function Reply({ run, now }: { run: Run; now: number }) {
  const rec = read(repliesAtom)[run.id]
  const mode = modeOf(run, rec, now)
  const text = currentOf(run, rec)?.text ?? ''
  const sending = mode === 'sending'
  return (
    <Stack gap="sm">
      {mode === 'failed' && <Text size="xs" tone="danger">Reply not sent. The session didn't respond.</Text>}
      <Textarea label={`Reply to ${shortName(run)}`} labelHidden placeholder="Reply" rows={2} value={text} disabled={sending} invalid={mode === 'empty'} onChange={(v) => draft(run.id, v, run.question?.askedAt ?? '')} />
      {mode === 'empty' && <Text size="xs" tone="danger">Write a reply first</Text>}
      <Row gap="sm" align="center" wrap>
        <Button size="sm" disabled={sending} onPress={() => void send(run, text, true)}>{sending ? 'Sending…' : mode === 'failed' ? 'Try again' : 'Send reply'}</Button>
        <OpenSession run={run} />
      </Row>
    </Stack>
  )
}

function StateCallout({ run, now }: { run: Run; now: number }) {
  const c = calloutOf(run, now)
  if (!c) return null
  return (
    <Callout tone={c.tone} icon={c.tone === 'danger' ? 'error' : 'warning'} title={c.text}>
      {run.state === 'Needs you' && run.question?.replySupported ? <Reply run={run} now={now} /> : <OpenSession run={run} />}
    </Callout>
  )
}

/** "Issue · PR #1176 · Draft · Checks running"; a split issue shows "Issue" only, as its PRs are on the lanes. A done run shows its outcome. */
function LinksRow({ run, now }: { run: Run; now: number }) {
  const outcome = outcomeOf(run, now)
  if (outcome) {
    return (
      <Row gap="sm" align="center" wrap>
        <Link href={outcome.pr.url}>{`PR #${outcome.pr.number}`}</Link>
        <Text size="xs" muted>{outcome.text}</Text>
      </Row>
    )
  }
  const pr = run.lanes.length ? undefined : run.prs[0]
  if (!run.url && !pr) return null
  return (
    <Row gap="sm" align="center" wrap>
      {run.url && <Link href={run.url}>Issue</Link>}
      {pr && <PrParts pr={pr} />}
    </Row>
  )
}


/** A split run's lanes inside its card, when no epic runs and so no Lanes tab shows them. */
function Lanes({ run }: { run: Run }) {
  return (
    <Stack gap="xs">
      <Text muted size="xs">{plural(run.lanes.length, 'lane')}</Text>
      {run.lanes.map((l) => {
        const pr = l.prs.find((p) => p.state === 'Open' || p.state === 'Draft')
        return (
          <Stack key={l.id} gap="xs">
            <Row gap="sm" align="center" wrap>
              <Text size="xs">{laneName(run, l)}</Text>
              <Badge tone={stateTone(l.state)}>{l.state}</Badge>
            </Row>
            {pr && <Row gap="sm" align="center" wrap><PrParts pr={pr} checksOnly /></Row>}
          </Stack>
        )
      })}
    </Stack>
  )
}

const STEP_TONE = { Doing: 'accent', Blocked: 'neutral', Failed: 'danger' } as const

function Steps({ run, now }: { run: Run; now: number }) {
  return (
    <List label="Steps">
      {run.steps.map((s) => (
        <ListItem key={s.id} title={s.title} description={stepNote(s, now) ?? undefined} icon={s.state === 'Done' ? 'check' : undefined}>
          {s.state in STEP_TONE ? <Badge tone={STEP_TONE[s.state as keyof typeof STEP_TONE]}>{s.state}</Badge> : <Text muted size="xs">{s.state}</Text>}
        </ListItem>
      ))}
    </List>
  )
}

function Body({ run, now, withLanes, stale }: { run: Run; now: number; withLanes: boolean; stale: boolean }) {
  const steps = read(openStepsAtom)[run.id] ?? false
  const progress = progressOf(run)
  const next = nowLine(run, now)
  const sent = modeOf(run, read(repliesAtom)[run.id], now) === 'sent'
  const loading = isLoading(run)
  const quiet = !loading && !run.steps.length
  // Open session sits in the Callout when there is one, and on the no-steps line when there are no steps.
  const sessionHere = !calloutOf(run, now) && !quiet
  const details = detailsOf(run, now)
  const agent = read(modelAtom)?.workspaces.find((w) => w.shownIn === run.id)?.agent
  return (
    <Stack gap="sm">
      {titleCut(title(run)) && <Text weight="medium">{title(run)}</Text>}
      {run.state !== 'Needs you' && <AgentText agent={agent} now={now} />}
      {stale && staleLine(run, now) && (
        // shortcut: Text takes no icon, so the stale line is warning text without the warning glyph (§12b).
        <Row gap="sm" align="center" wrap>
          <Text size="xs" tone="warning">{staleLine(run, now)}</Text>
          <Link onPress={() => void refresh()}>Try again</Link>
        </Row>
      )}
      {sent && <Text size="xs" tone="success">Reply sent.</Text>}
      <StateCallout run={run} now={now} />
      <LinksRow run={run} now={now} />
      {loading && (
        <Stack gap="xs">
          <Skeleton shape="text" lines={2} label="Loading steps" />
          <Text muted size="xs">Loading steps</Text>
        </Stack>
      )}
      {quiet && (
        <Row gap="sm" align="center" wrap>
          {!agent && <Text size="xs">This session reports no steps.</Text>}
          <OpenSession run={run} />
        </Row>
      )}
      {/* shortcut: the host's Progress may draw its percent; the board drops it on run cards (§12 line 5). */}
      {progress && (progress.bar ? <Progress label={progress.label} value={progress.value} /> : <Text size="xs">{progress.label}</Text>)}
      {next && !steps && <Text size="xs">{next}</Text>}
      {withLanes && run.lanes.length > 0 && <Lanes run={run} />}
      {(run.steps.length > 0 || (sessionHere && run.hasSession)) && (
        <Row gap="md" align="center" wrap>
          {run.steps.length > 0 && <Link onPress={() => update(openStepsAtom, (m) => ({ ...m, [run.id]: !steps }))}>{steps ? 'Hide steps' : `Show ${run.steps.length} steps`}</Link>}
          {sessionHere && <OpenSession run={run} />}
        </Row>
      )}
      {steps && <Steps run={run} now={now} />}
      {steps && details.length > 0 && <KeyValue label="Details" items={details} />}
      {removable(run) && (
        <Stack gap="xs">
          <Row>
            <Button size="xs" variant="outline" onPress={() => void remove(run)}>Remove from panel</Button>
          </Row>
          {read(removeErrorAtom)[run.id] && <Text size="xs" tone="danger">{read(removeErrorAtom)[run.id]}</Text>}
        </Stack>
      )}
    </Stack>
  )
}

type CardProps = { run: Run; open: boolean; now: number; withLanes: boolean; stale: boolean }

/** One issue or task run (§12): title and Badge, line 2, and the body when open. */
export function RunCard({ run, open, now, withLanes, stale }: CardProps) {
  const badge = badgeOf(run)
  const line = open ? (stale ? null : ageLine(run, now)) : ((stale && staleLine(run, now)) || (foldedLine(run, now) ?? ageLine(run, now)))
  return (
    <Box border radius="md" padding="sm">
      <Row gap="sm" align="start" wrap>
        <Box grow width="0%" minWidth={180}>
          <Collapsible title={title(run)} description={line ?? undefined} open={open} onChange={(o) => fold(run, o)}>
            <Body run={run} now={now} withLanes={withLanes} stale={stale} />
          </Collapsible>
        </Box>
        {/* shortcut: at 220 the Badge wraps under the title, not onto line 2 beside the age (§12b); fine once a host Collapsible takes a trailing slot. */}
        <Box paddingY="sm">
          <Badge tone={badge.tone}>{badge.text}</Badge>
        </Box>
      </Row>
    </Box>
  )
}

/** Which runs draw, which is open, and what "+N more run" hides; the shell's chip and callouts read the same. */
export function runView(runs: readonly Run[], epics: readonly Epic[]) {
  const sorted = sortRuns(runs)
  const toggles = read(openRunsAtom)
  const byRule = openRunId(sorted, epics)
  const all = read(moreRunsAtom) || sorted.length <= RUNS_SHOWN
  const shown = all ? sorted : sorted.slice(0, RUNS_SHOWN)
  const isOpen = (r: Run) => shown.includes(r) && foldOf(toggles[r.id], r, r.id === byRule)
  return { sorted, shown, hidden: all ? [] : sorted.slice(RUNS_SHOWN), isOpen }
}

/** Opens a run's card from a top Callout, past "+N more run" if need be. */
export function goToRun(run: Run) {
  set(moreRunsAtom, true)
  fold(run, true)
}

/** The run cards, most attention first, then "+N more run". `allFail` moves the stale line to one Callout under the header. */
export function RunList({ runs, epics, now, allFail }: { runs: Run[]; epics: Epic[]; now: number; allFail: boolean }) {
  const { shown, hidden, isOpen } = runView(runs, epics)
  return (
    <Stack gap="sm">
      {shown.map((r) => <RunCard key={r.id} run={r} open={isOpen(r)} now={now} withLanes={epics.length === 0} stale={!allFail && !!r.readError} />)}
      {hidden.length > 0 && <Row><Link onPress={() => set(moreRunsAtom, true)}>{moreLine(hidden)}</Link></Row>}
    </Stack>
  )
}
