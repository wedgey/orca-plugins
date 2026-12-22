import { Badge, List, ListItem, Text } from 'orca'
import type { Step, Subtask } from '../model/types'
import { stepNote } from './run-card/derive'

const TONE = { Doing: 'accent', Blocked: 'neutral', Failed: 'danger' } as const

/** A step's state: a Badge while it matters, else quiet text. */
export const StepState = ({ state }: { state: Subtask['state'] }) =>
  state in TONE ? <Badge tone={TONE[state as keyof typeof TONE]}>{state}</Badge> : <Text muted size="xs">{state}</Text>

export function Steps({ steps, now }: { steps: readonly Step[]; now: number }) {
  return (
    <List label="Steps">
      {steps.map((s) => (
        <ListItem key={s.id} title={s.title} description={stepNote(s, now) ?? undefined} icon={s.state === 'Done' ? 'check' : undefined}>
          <StepState state={s.state} />
        </ListItem>
      ))}
    </List>
  )
}
