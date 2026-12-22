import { plugin, set } from 'orca'
import type { PanelContext } from 'orca'
import type { Model } from './model/types'
import { pruneReplies } from './panel/reply-box'
import { Shell } from './panel/shell'
import { modelAtom } from './panel/shell-state'
import { setupStartEpic } from './panel/start-epic/state'

/** A model saved by an older worker has no `runs` or `workspaces`; every reader below takes them as none. */
const withRuns = (m: Model): Model => (m.runs && m.workspaces ? m : { ...m, runs: m.runs ?? [], workspaces: m.workspaces ?? [] })

export function setup(ctx: PanelContext): void {
  setupStartEpic(ctx)
  const show = (model: Model) => { set(modelAtom, withRuns(model)); pruneReplies(withRuns(model)) }
  ctx.subscriptions.push(plugin.on('epics.changed', show))
  plugin.request('epics.get', {}).then(
    (model) => { if (!ctx.signal.aborted) show(model) },
    // shortcut: a failed first read shows no epics; the read-error states are #17's.
    () => ctx.signal.aborted || set(modelAtom, { epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] })
  )
}

export default function Panel() {
  return <Shell />
}
