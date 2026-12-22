import type { CheckScenario } from 'orca/testing'
import { epicA, epicB, twoEpics } from './shell-fixtures'

const A = epicA().id
const B = epicB().id
const repo = 'wedgey/orca-plugins'
const E = (n: number, title: string, ticketCount: number) => ({ id: `${repo}#${n}`, title, ticketCount })
const open = (epics = [E(1150, 'Coupon codes', 9), E(1151, 'Gift cards', 4)], running: string[] = []) => ({ epics, running, repo })
const form = (patch: Record<string, unknown>) => ({ plugin: { 'start-form': { open: true, epicId: '', notes: '', phase: 'idle', error: '', ...patch } } })
const empty = { 'epics.get': { epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } }
const withEpics = { 'epics.get': twoEpics() }
const skill = { 'settings.skill': { skill: 'run-epic' } }
const issues = () => ({ issues: [{ id: `${repo}#1171`, title: 'Coupon total rounds down at checkout' }, { id: `${repo}#1172`, title: 'Footer links open in the same tab' }], running: [], repo })

/** Shot each at 350 and 220 wide, dark and light (see the PR). */
export const startEpic: Record<string, CheckScenario> = {
  'start-form': { requests: { ...empty, 'epics.open': open(), ...skill }, persisted: form({}) },
  'start-card': { requests: { ...withEpics, 'epics.open': open(undefined, [A, B]), ...skill }, persisted: form({}) },
  // shortcut: a check frame has no act, so an open Select menu is not drawn; the closed Select is the frame and the menu is shot on the Mac.
  'start-select-open': { requests: { ...withEpics, 'epics.open': open(undefined, [A, B]), ...skill }, persisted: form({}) },
  'start-select-loading': { requests: { ...empty, 'epics.open': () => new Promise((r) => setTimeout(() => r(open()), 1500)) }, persisted: form({}) },
  'start-no-open-epics': { requests: { ...withEpics, 'epics.open': open([], [A, B]) }, persisted: form({}) },
  'start-starting': { requests: { ...withEpics, 'epics.open': open(), ...skill }, persisted: form({ epicId: `${repo}#1150`, phase: 'starting' }) },
  'start-starting-empty': { requests: { ...empty, 'epics.open': open(), ...skill }, persisted: form({ epicId: `${repo}#1150`, phase: 'starting' }) },
  'start-error': {
    requests: { ...withEpics, 'epics.open': open(), ...skill },
    persisted: form({ epicId: `${repo}#1150`, phase: 'error', error: "The orchestrator session didn't open: claude isn't installed in this workspace." })
  },
  'start-no-pick': { requests: { ...withEpics, 'epics.open': open(), ...skill }, persisted: form({ phase: 'nopick' }) },
  'start-load-failed': { requests: { ...empty, 'epics.open': { error: 'failed', reason: 'gh: could not reach github.com' } }, persisted: form({}) },
  'start-no-task-manager': { requests: { ...empty, 'epics.open': { error: 'not_found', reason: 'CLI not found: tried gh, /opt/homebrew/bin/gh, /usr/local/bin/gh' } }, persisted: form({}) },
  // U1 and U7: the tabs.
  'start-issue-tab': { requests: { ...empty, 'epics.open': open(), 'issues.open': issues(), ...skill }, persisted: form({ tab: 'issue', issueId: `${repo}#1171` }) },
  'start-task-tab': { requests: { ...empty, 'epics.open': open(), 'issues.open': issues(), ...skill }, persisted: form({ tab: 'task', text: 'Update the README for release 0.3.5' }) },
  'start-epic-tab-running': { requests: { ...withEpics, 'epics.open': open([E(1150, 'Coupon codes', 6)], [A]), 'issues.open': issues(), ...skill }, persisted: form({}) },
  'start-issue-no-pick': { requests: { ...empty, 'epics.open': open(), 'issues.open': issues(), ...skill }, persisted: form({ tab: 'issue', phase: 'nopick' }) },
  'start-task-no-pick': { requests: { ...empty, 'epics.open': open(), 'issues.open': issues(), ...skill }, persisted: form({ tab: 'task', phase: 'nopick' }) },
  'start-issue-is-epic': { requests: { ...empty, 'epics.open': open(), 'issues.open': issues(), ...skill }, persisted: form({ tab: 'issue', issueId: `${repo}#1171`, phase: 'invalid', error: 'This issue is an epic. Use the Epic tab.' }) },
  'start-issue-launch-failed': {
    requests: { ...empty, 'epics.open': open(), 'issues.open': issues(), ...skill },
    persisted: form({ tab: 'issue', issueId: `${repo}#1171`, phase: 'error', error: 'Agent claude is not installed in this workspace.' })
  },
  'start-issue-loading': { requests: { ...empty, 'epics.open': open(), 'issues.open': () => new Promise((r) => setTimeout(() => r(issues()), 1500)) }, persisted: form({ tab: 'issue' }) },
  'start-issue-load-failed': { requests: { ...empty, 'epics.open': open(), 'issues.open': { error: 'failed', reason: 'gh: could not reach github.com' } }, persisted: form({ tab: 'issue' }) },
  'start-issue-no-task-manager': { requests: { ...empty, 'epics.open': open(), 'issues.open': { error: 'not_found', reason: 'CLI not found' } }, persisted: form({ tab: 'issue' }) },
  'start-skill-missing': { requests: { ...empty, 'epics.open': open(), 'issues.open': issues(), 'settings.skill': { skill: null } }, persisted: form({}) },
  // The palette toast points at the panel with no epic: that frame is `empty-activity`. The toast itself is a Mac step.
}
