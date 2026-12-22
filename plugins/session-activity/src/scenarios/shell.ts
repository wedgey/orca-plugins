import type { CheckScenario } from 'orca/testing'
import dump from '../../test/model-dump-epic-11.json'
import type { Model } from '../model/types'
import { linkedEpic, loadingEpic, oneEpic, twoEpics } from './shell-fixtures'

const id = (n: number) => `wedgey/orca-plugins#${n}`
/** #1105 quiet for 34 min: its lane line turns warning. */
const quiet = (): Model => {
  const m = oneEpic()
  m.epics[0].tickets = m.epics[0].tickets.map((t) => (t.number === 1105 ? { ...t, lastActivityAt: new Date(Date.now() - 34 * 60_000).toISOString() } : t))
  return m
}

const serve = (model: Model): CheckScenario => ({ requests: { 'epics.get': model } })

/** Shot each at 350 and 220 wide, dark and light (see the PR). */
export const shell: Record<string, CheckScenario> = {
  'shell-two-epics': serve(twoEpics()),
  'shell-second-epic-open': { ...serve(twoEpics()), persisted: { plugin: { 'open-epics': { 'wedgey/orca-plugins#1103': false, 'wedgey/orca-plugins#1140': true } } } },
  // shortcut: a check frame has no act, so keyboard focus is not drawn; the ring is host-drawn on the same frame, shot on the Mac.
  'shell-focus-epic-row': { ...serve(twoEpics()), persisted: { plugin: { 'open-epics': { 'wedgey/orca-plugins#1103': false, 'wedgey/orca-plugins#1140': true } } } },
  'shell-first-load': serve({ epics: [loadingEpic()], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }),
  'shell-one-epic': serve(oneEpic()),
  // A workspace links the epic and no Orca run exists: GitHub states only, no session links.
  'shell-linked-epic': serve(linkedEpic()),
  'shell-linked-epic-narrow': serve(linkedEpic()),
  'shell-narrow': serve(twoEpics()),
  // After Reply: #1107 open, so the header drops its "1 needs you" chip.
  'shell-ask-open': { ...serve(oneEpic()), persisted: { plugin: { 'open-tickets': { [id(1107)]: true } } } },
  'lanes-tab': { ...serve(twoEpics()), persisted: { plugin: { tab: 'lanes' } } },
  'lanes-tab-narrow': { ...serve(twoEpics()), persisted: { plugin: { tab: 'lanes' } } },
  'lanes-tab-row-open': { ...serve(twoEpics()), persisted: { plugin: { tab: 'lanes', 'open-lanes': { [id(1105)]: true } } } },
  'lanes-tab-one-epic-stuck': { ...serve(quiet()), persisted: { plugin: { tab: 'lanes' } } },
  'activity-tab-narrow': { ...serve(twoEpics()), persisted: { plugin: { tab: 'activity' } } },
  'activity-tab': { ...serve(twoEpics()), persisted: { plugin: { tab: 'activity' } } },
  'shell-real-model': serve(dump as unknown as Model)
}
