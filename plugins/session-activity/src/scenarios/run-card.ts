// Run cards (U2, U3, U4, U6, U8, U9): one scenario per board tile, each with a "-narrow" twin shot at 220.
import type { CheckScenario } from 'orca/testing'
import type { Epic, Model, Run } from '../model/types'
import * as f from './run-fixtures'
import { activity, epicA } from './shell-fixtures'

const model = (runs: Run[], epics: Epic[] = [], extra: Partial<Model> = {}): Model => ({ epics, runs, workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [], ...extra })
const serve = (m: Model, plugin: Record<string, unknown> = {}): CheckScenario => ({ requests: { 'epics.get': m }, persisted: { plugin } })
const steps = (r: Run) => ({ 'open-steps': { [r.id]: true } })
const quiet = (e: Epic): Epic => ({ ...e, counts: { ...e.counts, needsYou: 0, failed: 0 }, tickets: e.tickets.filter((t) => t.state !== 'Needs you' && t.state !== 'Failed') })
const both = { activity: [...activity(), ...f.runActivity()] }

const tiles: Record<string, CheckScenario> = {
  // U2
  'run-issue': serve(model([f.issueRun()])),
  'run-issue-steps': serve(model([f.issueRun()]), steps(f.issueRun())),
  'run-merge-ready': serve(model([f.mergeReady()])),
  'run-checks-failing': serve(model([f.checksFailing()])),
  'run-no-steps': serve(model([f.noSteps()])),
  // U3
  'run-task': serve(model([f.taskRun()])),
  'run-task-steps': serve(model([f.taskRun()]), steps(f.taskRun())),
  'run-task-needs-you': serve(model([f.taskNeedsYou()])),
  'run-task-failed': serve(model([f.taskFailed()])),
  'run-task-done': serve(model([f.taskDone()])),
  // U6
  'run-done': serve(model([f.merged()])),
  'run-done-steps': serve(model([f.merged()]), steps(f.merged())),
  'run-task-done-pr': serve(model([f.taskDoneWithPr()])),
  'run-stopped': serve(model([f.taskStopped()])),
  'run-canceled': serve(model([f.canceledRun()])),
  'run-finished-folds': serve(model([f.merged(), f.taskRun()])),
  'run-issue-needs-you': serve(model([f.issueNeedsYou()])),
  'run-stuck': serve(model([f.stuck()])),
  'run-loading': serve(model([f.loadingRun()])),
  // U8
  'run-stale-read': serve(model([f.staleRead(), f.taskRun()])),
  'run-all-reads-fail': serve(model([f.staleRead(), f.taskRun({ readError: { source: 'github', message: 'x' }, lastReadAt: f.minsAgo(4) })])),
  // U4
  'runs-with-epic': serve(model([f.taskRun()], [epicA()], both)),
  'runs-with-epic-lanes': serve(model([f.taskRun()], [epicA()], both), { tab: 'lanes' }),
  'runs-with-epic-activity': serve(model([f.taskRun()], [epicA()], both), { tab: 'activity' }),
  'runs-three-with-epic': serve(model([f.taskRun(), f.issueRun(), f.taskOther()], [epicA()])),
  'runs-folded-ask': serve(model([f.taskRun(), f.issueNeedsYou()], [quiet(epicA())])),
  // U9
  'runs-split-lanes': serve(model([f.splitRun(), f.taskRun()], [quiet(epicA())], { ...both, workspaces: [], lanes: { inUse: 3, cap: 3 } }), { tab: 'lanes' }),
  'runs-split-lane-open': serve(model([f.splitRun(), f.taskRun()], [quiet(epicA())], { lanes: { inUse: 3, cap: 3 } }), { tab: 'lanes', 'open-lanes': { [`${f.splitRun().id}:task_ui`]: true } }),
  'run-split-no-epic': serve(model([f.splitRun()]))
}

export const runCard: Record<string, CheckScenario> = Object.fromEntries(Object.entries(tiles).flatMap(([name, s]) => [[name, s], [`${name}-narrow`, s]]))
