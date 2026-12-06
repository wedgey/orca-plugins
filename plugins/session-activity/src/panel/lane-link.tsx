import { Callout, Link, Stack, atom, plugin, read, update } from 'orca'

/** The reason the last "Open lane session" press failed, by ticket id; not persisted. */
const laneErrorAtom = atom<Record<string, string>>({})

const setError = (id: string, reason: string | null) =>
  update(laneErrorAtom, (m) => {
    const { [id]: _, ...rest } = m
    return reason === null ? rest : { ...rest, [id]: reason }
  })

async function open(ticketId: string) {
  try {
    const answer = await plugin.request('session.open', { kind: 'lane', ticketId })
    setError(ticketId, answer.opened ? null : answer.reason || "Couldn't open the lane session.")
  } catch (e) {
    setError(ticketId, e instanceof Error && e.message ? e.message : "Couldn't open the lane session.")
  }
}

/** "Open lane session", and a warning Callout (the read-error pattern) when the worker can't open it. */
export function LaneLink({ ticketId }: { ticketId: string }) {
  const error = read(laneErrorAtom)[ticketId]
  return (
    <Stack gap="xs">
      <Link onPress={() => void open(ticketId)}>Open lane session</Link>
      {error && <Callout tone="warning" icon="warning" title={error} />}
    </Stack>
  )
}
