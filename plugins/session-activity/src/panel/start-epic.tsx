import { Button, Callout, Card, Field, Heading, Link, Row, Select, Spinner, Stack, Text, Textarea, read, set } from 'orca'
import type { StartEpicProps } from './seams'
import { numberOf } from './shell-derive'
import { blank, formAtom, listAtom, loadList, resetStart, skillAtom, startEpic } from './start-epic/state'
import type { Form } from './start-epic/state'

const NO_TASK_MANAGER = 'Connect GitHub, GitLab, Linear or Jira in Orca Settings to run an epic.'

/** "#1103", "#1103 and #1140", "#1, #2 and #3". */
const hashes = (ids: string[]) => {
  const n = ids.map((id) => `#${numberOf(id)}`)
  return n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`
}

export function StartEpic({ placement, open, onOpenChange }: StartEpicProps) {
  const f = read(formAtom)
  const isOpen = open || f.open
  if (placement === 'button') {
    return (
      <Button
        size="xs"
        variant="outline"
        onPress={() => {
          if (!isOpen) loadList()
          resetStart()
          set(formAtom, { ...blank, notes: f.notes })
          onOpenChange(!isOpen)
        }}
      >
        Start epic
      </Button>
    )
  }
  if (placement === 'form' && !isOpen) return null
  const body = <Body f={f} placement={placement} onOpenChange={onOpenChange} />
  if (placement === 'form') return <Card title="Start epic">{body}</Card>
  return (
    <Stack gap="md">
      <Heading level={2}>Start epic</Heading>
      {body}
    </Stack>
  )
}

function Body({ f, placement, onOpenChange }: { f: Form; placement: StartEpicProps['placement']; onOpenChange: (open: boolean) => void }) {
  const list = read(listAtom)
  const skill = read(skillAtom)
  const cancel = () => {
    resetStart()
    set(formAtom, blank)
    onOpenChange(false)
  }
  const cancelButton = placement === 'form' && (
    <Button variant="outline" onPress={cancel}>
      Cancel
    </Button>
  )
  if (list === null) return <Stack gap="sm"><Spinner label="Loading open epics from GitHub…" />{cancelButton}</Stack>
  if ('error' in list) {
    if (list.error === 'not_found') return <Stack gap="sm"><Text>{NO_TASK_MANAGER}</Text>{cancelButton}</Stack>
    return (
      <Callout tone="danger" icon="error" title="Couldn't load open epics">
        <Stack gap="sm">
          <Text size="xs">{list.reason}</Text>
          <Row gap="sm">
            <Button onPress={loadList}>Try again</Button>
            {cancelButton}
          </Row>
        </Stack>
      </Callout>
    )
  }
  const running = list.running
  const offered = list.epics.filter((e) => !running.includes(e.id))
  if (!offered.length)
    return (
      <Stack gap="sm">
        <Text>{list.repo ? `There are no open epics in ${list.repo}.` : 'There are no open epics here.'}</Text>
        <Row gap="md">
          {cancelButton}
          {list.repo && <Link href={`https://github.com/${list.repo}`}>Open GitHub</Link>}
        </Row>
      </Stack>
    )
  const picked = offered.some((e) => e.id === f.epicId) ? f.epicId : offered.length === 1 ? offered[0].id : ''
  const starting = f.phase === 'starting'
  const pickedEpic = offered.find((e) => e.id === picked)
  const helper = pickedEpic
    ? `${pickedEpic.ticketCount} ${pickedEpic.ticketCount === 1 ? 'ticket' : 'tickets'}`
    : running.length
      ? `${hashes(running)} ${running.length === 1 ? 'is' : 'are'} already running here.`
      : undefined
  const edit = (patch: Partial<Form>) => set(formAtom, { ...f, ...patch, phase: 'idle' })
  const shownId = f.epicId || picked
  return (
    <Stack gap="md">
      {placement === 'panel' && (
        // shortcut: "3" is the default lane cap; the worker's laneCap setting is not sent to the panel, so the line can lag a changed cap.
        <Text muted size="xs">Pick an open epic. The orchestrator works through its tickets, 3 at a time.</Text>
      )}
      <Field label="Epic" description={f.phase === 'nopick' ? undefined : helper} error={f.phase === 'nopick' ? 'Pick an epic first' : undefined}>
        <Select
          label="Epic"
          labelHidden
          value={picked}
          placeholder="Pick an epic"
          options={offered.map((e) => ({ value: e.id, label: `#${numberOf(e.id)} ${e.title}` }))}
          disabled={starting}
          onChange={(epicId) => edit({ epicId })}
        />
      </Field>
      <Textarea label="Notes (optional)" placeholder="Anything the orchestrator should know" rows={3} value={f.notes} disabled={starting} onChange={(notes) => edit({ notes })} />
      {skill !== undefined && <Text muted size="xs">{skill ? `Skill: ${skill} (from settings)` : 'Skill: none (set one in the plugin settings)'}</Text>}
      {starting && (
        <Stack gap="xs">
          <Spinner label={`Starting epic #${numberOf(shownId)}…`} />
          <Text muted size="xs">Opening the orchestrator session</Text>
          <Button variant="outline" onPress={cancel}>
            {placement === 'form' ? 'Cancel' : 'Start over'}
          </Button>
        </Stack>
      )}
      {f.phase === 'error' && (
        <Callout tone="danger" icon="error" title={`Couldn't start epic #${numberOf(shownId)}`}>
          <Stack gap="sm">
            <Text size="xs">{f.error}</Text>
            <Row gap="md">
              <Button onPress={() => edit({})}>Try again</Button>
            </Row>
          </Stack>
        </Callout>
      )}
      {(f.phase === 'idle' || f.phase === 'nopick') && (
        <Row gap="sm" wrap>
          <Button variant="solid" onPress={() => void startEpic(f, picked, onOpenChange)}>
            Start epic
          </Button>
          {cancelButton}
        </Row>
      )}
    </Stack>
  )
}
