import type { CheckScenario } from 'orca/testing'
import dump from '../../test/model-dump-epic-11.json'
import type { Model } from '../model/types'
import { loadingEpic, oneEpic, twoEpics } from './shell-fixtures'

const serve = (model: Model): CheckScenario => ({ requests: { 'epics.get': model } })

/** Shot each at 350 and 220 wide, dark and light (see the PR). */
export const shell: Record<string, CheckScenario> = {
  'shell-two-epics': serve(twoEpics()),
  'shell-second-epic-open': { ...serve(twoEpics()), persisted: { plugin: { 'open-epics': { 'wedgey/orca-plugins#1103': false, 'wedgey/orca-plugins#1140': true } } } },
  // shortcut: a check frame has no act, so keyboard focus is not drawn; the ring is host-drawn on the same frame, shot on the Mac.
  'shell-focus-epic-row': { ...serve(twoEpics()), persisted: { plugin: { 'open-epics': { 'wedgey/orca-plugins#1103': false, 'wedgey/orca-plugins#1140': true } } } },
  'shell-first-load': serve({ epics: [loadingEpic()], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] }),
  'shell-one-epic': serve(oneEpic()),
  'shell-narrow': serve(twoEpics()),
  'lanes-tab': { ...serve(twoEpics()), persisted: { plugin: { tab: 'lanes' } } },
  'activity-tab': { ...serve(twoEpics()), persisted: { plugin: { tab: 'activity' } } },
  'shell-real-model': serve(dump as unknown as Model)
}
