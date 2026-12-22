import { Box, Button, Callout, Field, Row, Select, Spinner, Stack, Tab, Tabs, Text, Textarea, read, set } from 'orca'
import type { StartEpicProps } from './seams'
import { labelOf } from '../model/label'
import { numberOf } from './shell-derive'
import { modelAtom } from './shell-state'
import { blank, formAtom, issuesAtom, listAtom, loadEpics, loadIssues, loadList, resetStart, skillAtom, startEpic, tabOf } from './start-epic/state'
import type { Form, Kind } from './start-epic/state'
import { WebLink } from './web-link'

/** "#1103", "#1103 and #1140", "#1, #2 and #3". */
const hashes = (ids: string[]) => {
  const n = ids.map(labelOf)
  return n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`
}

const NO_PICK: Record<Kind, string> = { epic: 'Pick an epic.', issue: 'Pick an issue.', task: 'Describe the task.' }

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
        Start
      </Button>
    )
  }
  if (!isOpen) return null
  return (
    <Box border radius="md" padding="sm">
      <Body f={f} onOpenChange={onOpenChange} />
    </Box>
  )
}

type Option = { value: string; label: string }
type Picker = { kind: 'epic' | 'issue'; options: Option[]; running: string[]; repo?: string; helper: (picked: string) => string | undefined }

/** The Epic or Issue tab's list: loading, failed, empty, or the picker. */
function listView(kind: 'epic' | 'issue'): Picker | { node: 'loading' | 'missing' | 'failed' | 'none'; reason?: string; repo?: string } {
  const list = kind === 'epic' ? read(listAtom) : read(issuesAtom)
  if (list === null) return { node: 'loading' }
  if ('error' in list) return { node: list.error === 'not_found' ? 'missing' : 'failed', reason: list.reason }
  const items: { id: string; title: string; ticketCount?: number }[] = 'epics' in list ? list.epics : list.issues
  const offered = items.filter((e) => !list.running.includes(e.id))
  if (!offered.length) return { node: 'none', repo: list.repo }
  const cap = read(modelAtom)?.lanes.cap ?? 3
  const runs = list.running.length ? `${hashes(list.running)} already ${list.running.length === 1 ? 'runs' : 'run'} in this workspace.` : ''
  return {
    kind,
    options: offered.map((e) => ({ value: e.id, label: `#${numberOf(e.id)} ${e.title}` })),
    running: list.running,
    repo: list.repo,
    helper: (picked) => {
      if (kind === 'issue') return picked ? 'One session works the issue and opens one PR.' : undefined
      const epic = offered.find((e) => e.id === picked)
      const line = epic ? `${epic.ticketCount} ${epic.ticketCount === 1 ? 'ticket' : 'tickets'}, ${cap} at a time` : ''
      return [line, runs].filter(Boolean).join(' · ') || undefined
    }
  }
}

const WHAT: Record<'epic' | 'issue', [string, string]> = { epic: ['epics', 'an epic'], issue: ['issues', 'an issue'] }

function Body({ f, onOpenChange }: { f: Form; onOpenChange: (open: boolean) => void }) {
  const tab = tabOf(f)
  const skill = read(skillAtom)
  const cancel = () => {
    resetStart()
    set(formAtom, blank)
    onOpenChange(false)
  }
  const cancelButton = (
    <Button variant="outline" onPress={cancel}>
      Cancel
    </Button>
  )
  const edit = (patch: Partial<Form>) => set(formAtom, { ...f, ...patch, phase: 'idle' })
  const tabs = (
    // A tab switch resets the phase, so it must not happen while a start is in flight.
    <Tabs label="Start" value={tab} onChange={(v) => f.phase === 'starting' || edit({ tab: v as Kind })}>
      <Tab value="epic" label="Epic" disabled={f.phase === 'starting'} />
      <Tab value="issue" label="Issue" disabled={f.phase === 'starting'} />
      <Tab value="task" label="Task" disabled={f.phase === 'starting'} />
    </Tabs>
  )
  const list = tab === 'task' ? null : listView(tab)
  if (list && 'node' in list) {
    const [plural, one] = WHAT[tab as 'epic' | 'issue']
    const retry = tab === 'epic' ? loadEpics : loadIssues
    return (
      <Stack gap="md">
        {tabs}
        {list.node === 'loading' && <Spinner label={tab === 'epic' ? 'Loading open epics from GitHub…' : 'Reading open issues from GitHub…'} />}
        {/* shortcut: the host has no way for a plugin to open Orca Settings, so a missing task manager names the CLI to install instead of an Open Orca Settings button. */}
        {list.node === 'missing' && <Text>{`Install the GitHub CLI (gh) on this computer to run ${one}.`}</Text>}
        {list.node === 'failed' && (
          <Callout tone="danger" icon="error" title={`Couldn't load open ${plural} from GitHub.`}>
            <Stack gap="sm">
              {list.reason && <Text size="xs">{list.reason}</Text>}
              <Row><Button onPress={retry}>Try again</Button></Row>
            </Stack>
          </Callout>
        )}
        {list.node === 'none' && <Text>{list.repo ? `There are no open ${plural} in ${list.repo}.` : `There are no open ${plural} here.`}</Text>}
        <Row gap="md" align="center">
          {cancelButton}
          {list.node === 'none' && list.repo && <WebLink href={`https://github.com/${list.repo}`}>Open GitHub</WebLink>}
        </Row>
      </Stack>
    )
  }
  const chosen = tab === 'epic' ? f.epicId : (f.issueId ?? '')
  const picked = list ? (list.options.some((o) => o.value === chosen) ? chosen : list.options.length === 1 ? list.options[0].value : '') : ''
  const starting = f.phase === 'starting'
  const fieldError = f.phase === 'nopick' ? NO_PICK[tab] : f.phase === 'invalid' ? f.error : undefined
  const shownId = picked || chosen
  const what = tab === 'task' ? 'the task' : `${tab === 'epic' ? 'epic ' : ''}#${numberOf(shownId)}`
  return (
    <Stack gap="md">
      {tabs}
      {list ? (
        <Field label={tab === 'epic' ? 'Epic' : 'Issue'} description={fieldError ? undefined : list.helper(picked)} error={fieldError}>
          <Select
            label={tab === 'epic' ? 'Epic' : 'Issue'}
            labelHidden
            value={picked}
            placeholder={tab === 'epic' ? 'Pick an epic' : 'Pick an issue'}
            options={list.options}
            disabled={starting}
            onChange={(id) => edit(tab === 'epic' ? { epicId: id } : { issueId: id })}
          />
        </Field>
      ) : (
        <Field label="Task" description={fieldError ? undefined : 'One session works the task.'} error={fieldError}>
          <Textarea label="Task" labelHidden placeholder="What should the session do?" rows={2} value={f.text ?? ''} invalid={!!fieldError} disabled={starting} onChange={(text) => edit({ text })} />
        </Field>
      )}
      {/* shortcut: atoms cannot read the panel width, so Notes stays a box at 220 instead of the "Add notes" Link. */}
      <Textarea label="Notes (optional)" placeholder={tab === 'epic' ? 'Anything the orchestrator should know' : 'Anything the session should know'} rows={3} value={f.notes} disabled={starting} onChange={(notes) => edit({ notes })} />
      {tab === 'epic' && skill === null && <Text muted size="xs">Skill: none (set one in the plugin settings)</Text>}
      {starting && (
        <Stack gap="xs">
          <Spinner label={tab === 'task' ? 'Starting the task…' : `Starting ${what}…`} />
          <Text muted size="xs">{tab === 'epic' ? 'Opening the orchestrator session' : 'Opening the session'}</Text>
          <Button variant="outline" onPress={cancel}>
            Cancel
          </Button>
        </Stack>
      )}
      {f.phase === 'error' && (
        // Start below stays the retry (§11b), so the Callout holds only the reason.
        <Callout tone="danger" icon="error" title={`Couldn't start ${tab === 'task' ? 'the task' : `#${numberOf(shownId)}`}.`}>
          <Text size="xs">{f.error}</Text>
        </Callout>
      )}
      {!starting && (
        <Row gap="sm" wrap>
          <Button variant="solid" onPress={() => void startEpic(f, picked, onOpenChange)}>
            Start
          </Button>
          {cancelButton}
        </Row>
      )}
    </Stack>
  )
}
