import type { CheckScenario } from 'orca/testing'
import dump from '../../test/model-dump-epic-11.json'
import type { Model } from '../model/types'
import { epic, loadingEpic, oneEpic, ticket, twoEpics } from './shell-fixtures'

const serve = (model: Model): CheckScenario => ({ requests: { 'epics.get': model } })

/** Shot each at 350 and 220 wide, dark and light (see the PR). */
export const shell: Record<string, CheckScenario> = {
  'shell-two-epics': serve(twoEpics()),
  'shell-second-epic-open': { ...serve(twoEpics()), persisted: { plugin: { 'open-epics': { 'wedgey/orca-plugins#1103': false, 'wedgey/orca-plugins#1140': true } } } },
  // shortcut: a check frame has no act, so keyboard focus is not drawn; the ring is host-drawn on the same frame, shot on the Mac.
  'shell-focus-epic-row': { ...serve(twoEpics()), persisted: { plugin: { 'open-epics': { 'wedgey/orca-plugins#1103': false, 'wedgey/orca-plugins#1140': true } } } },
  'shell-first-load': serve({ epics: [loadingEpic()], activity: [] }),
  'shell-one-epic': serve(oneEpic()),
  'shell-narrow': serve({ epics: [epic(1200, 'A long epic title that has to wrap at two hundred and twenty pixels wide without cutting anything off', [ticket(1200, 1201, 'A long ticket title that wraps on a narrow panel and still reads', 'Needs you', { question: { text: 'A long question that keeps going to show how the callout clamps it to a couple of lines when the panel is narrow.', askedAt: new Date().toISOString(), replySupported: true } })])], activity: [] }),
  'lanes-tab': { ...serve(twoEpics()), persisted: { plugin: { tab: 'lanes' } } },
  'activity-tab': { ...serve(twoEpics()), persisted: { plugin: { tab: 'activity' } } },
  'shell-real-model': serve(dump as unknown as Model)
}
