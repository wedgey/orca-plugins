import { Link, Row, Stack, Text, atom, plugin, read, update } from 'orca'
import type { PluginRequests } from 'orca'

type Open = PluginRequests['session.open']['input']

/** The reason the last open press failed, by placement and id; not persisted. */
const laneErrorAtom = atom<Record<string, string>>({})

const setError = (id: string, reason: string | null) =>
  update(laneErrorAtom, (m) => {
    const { [id]: _, ...rest } = m
    return reason === null ? rest : { ...rest, [id]: reason }
  })

async function open(key: string, input: Open, failed: string) {
  try {
    const answer = await plugin.request('session.open', input)
    setError(key, answer.opened ? null : answer.reason || failed)
  } catch {
    setError(key, failed)
  }
}

/** A Link that opens a session, and the reason in warning text when the worker can't open it. */
export function SessionLink({ input, place, label }: { input: Open; place: string; label: string }) {
  const key = `${place}:${input.ticketId ?? input.runId ?? input.workspaceId ?? input.epicId}:${input.laneId ?? ''}`
  const error = read(laneErrorAtom)[key]
  const failed = `Couldn't open the ${input.kind === 'lane' ? 'lane ' : ''}session.`
  return (
    <Stack gap="xs">
      <Row><Link onPress={() => void open(key, input, failed)}>{label}</Link></Row>
      {error && <Text size="xs" tone="warning">{error}</Text>}
    </Stack>
  )
}

/** "Open lane session" for an epic ticket's lane. */
export const LaneLink = ({ ticketId, place }: { ticketId: string; place: string }) => <SessionLink input={{ kind: 'lane', ticketId }} place={place} label="Open lane session" />
