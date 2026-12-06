import { Link, Row, Stack, Text, atom, plugin, read, update } from 'orca'

/** The reason the last "Open lane session" press failed, by placement and ticket id; not persisted. */
const laneErrorAtom = atom<Record<string, string>>({})

const setError = (id: string, reason: string | null) =>
  update(laneErrorAtom, (m) => {
    const { [id]: _, ...rest } = m
    return reason === null ? rest : { ...rest, [id]: reason }
  })

async function open(key: string, ticketId: string) {
  try {
    const answer = await plugin.request('session.open', { kind: 'lane', ticketId })
    setError(key, answer.opened ? null : answer.reason || "Couldn't open the lane session.")
  } catch {
    setError(key, "Couldn't open the lane session.")
  }
}

/** "Open lane session", and the reason in warning text when the worker can't open it. */
export function LaneLink({ ticketId, place }: { ticketId: string; place: string }) {
  const key = `${place}:${ticketId}`
  const error = read(laneErrorAtom)[key]
  return (
    <Stack gap="xs">
      <Row><Link onPress={() => void open(key, ticketId)}>Open lane session</Link></Row>
      {error && <Text size="xs" tone="warning">{error}</Text>}
    </Stack>
  )
}
