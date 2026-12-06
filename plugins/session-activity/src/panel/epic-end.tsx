import { Button, Callout, Link, Row, Stack, Text, plugin, set } from 'orca'
import type { Epic } from '../model/types'
import { LaneLink } from './lane-link'
import { ago, numberOf } from './shell-derive'
import { modelAtom } from './shell-state'

/** A failed press leaves the button as it was, so pressing again is the retry; the worker's epics.changed does the rest. */
const settle = (p: Promise<unknown>) => p.catch(() => undefined)

const remove = (epic: Epic) =>
  settle(plugin.request('epic.remove', { epicId: epic.id }).then(() => plugin.request('epics.get', {})).then((m) => set(modelAtom, m)))

const tryAgain = () => settle(plugin.request('epics.refresh', {}).then((m) => set(modelAtom, m)))

const prs = (n: number) => `${n} PR${n === 1 ? '' : 's'}`

function Remove({ epic }: { epic: Epic }) {
  return (
    <Row gap="sm" align="center" wrap>
      <Button size="xs" variant="outline" onPress={() => void remove(epic)}>Remove from panel</Button>
      <Text muted size="xs">This doesn't change the epic in GitHub.</Text>
    </Row>
  )
}

/** The end Callout under the header: null while the epic runs. */
export function EpicEnd({ epic }: { epic: Epic }) {
  const n = numberOf(epic.id)
  const { merged, total } = epic.counts
  switch (epic.end) {
    case 'done':
      return (
        <Callout tone="success" icon="check" title={`#${n} is done. All ${total} tickets are merged.`}>
          <Remove epic={epic} />
        </Callout>
      )
    case 'merge-ready':
      return (
        <Callout tone="neutral" icon="info">
          <Stack gap="xs">
            <Text size="xs">{`#${n} is ready to merge. Merge the ${prs(epic.mergeReadyPrs.length)} and the orchestrator closes the epic.`}</Text>
            <Row gap="md" wrap>
              {epic.mergeReadyPrs.map((pr) => <Link key={pr.number} href={pr.url}>{`PR #${pr.number} · #${numberOf(pr.ticketId)}`}</Link>)}
            </Row>
            <Remove epic={epic} />
          </Stack>
        </Callout>
      )
    case 'failed': {
      const ticket = epic.tickets.find((t) => t.id === epic.failed?.ticketId)
      const pr = ticket?.prs[0]
      return (
        <Callout tone="warning" icon="warning" title={`#${n} ended: ${merged} of ${total} merged${ticket ? `, #${ticket.number} failed` : ''}.`}>
          <Stack gap="xs">
            {(ticket?.hasSession || pr) && (
              <Row gap="md" wrap>
                {ticket?.hasSession && <LaneLink ticketId={ticket.id} place="end" />}
                {pr && <Link href={pr.url}>{`PR #${pr.number}`}</Link>}
              </Row>
            )}
            <Remove epic={epic} />
          </Stack>
        </Callout>
      )
    }
    case 'stopped':
      return (
        <Callout tone="warning" icon="warning" title={`#${n} stopped: ${merged} of ${total} merged. The orchestrator is no longer running.`}>
          <Remove epic={epic} />
        </Callout>
      )
    default:
      return null
  }
}

/** One warning above the rows when a read failed; rows keep their text and times. Age counts from the oldest last good read. */
export function ReadError({ epics, now }: { epics: Epic[]; now: number }) {
  const failing = epics.filter((e) => e.readError)
  if (!failing.length) return null
  const source = failing[0].readError?.source === 'orca' ? 'Orca' : 'GitHub'
  const reads = failing.map((e) => e.lastReadAt).filter((t): t is string => t !== null).sort()
  const age = reads.length ? ` Showing data from ${ago(reads[0], now)} ago.` : ''
  return (
    <Callout tone="warning" icon="warning">
      <Stack gap="xs">
        <Text size="xs">{`Couldn't reach ${source}.${age}`}</Text>
        <Button size="xs" variant="outline" onPress={() => void tryAgain()}>Try again</Button>
      </Stack>
    </Callout>
  )
}
