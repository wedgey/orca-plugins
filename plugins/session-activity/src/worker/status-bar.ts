import type { OrcaWorkerApi } from 'orca/worker'
import type { Epic } from '../model/types'

export type StatusBarItem = { visible: false } | { visible: true; text: string; tone: 'accent' | 'warning' | 'danger' | 'success'; tooltip: string }

const sum = (epics: readonly Epic[], f: (e: Epic) => number) => epics.reduce((n, e) => n + f(e), 0)
const needsYou = (e: Epic) => e.counts.needsYou + e.counts.stuck
const hash = (e: Epic) => e.id.slice(e.id.lastIndexOf('#'))

function tooltipLine(e: Epic, several: boolean): string {
  const needs = needsYou(e)
  const named = several && needs === 1 ? e.tickets.find((t) => t.state === 'Needs you' || t.state === 'Stuck') : undefined
  const parts = [
    `${e.counts.activeLanes} of ${e.counts.cap} lanes active`,
    needs && (named ? `#${named.number} needs you` : `${needs} needs you`),
    e.counts.failed && `${e.counts.failed} failed`
  ]
  return `Epic ${hash(e)}: ${parts.filter(Boolean).join(', ')}`
}

/** The one status-bar item: the worst state wins (failed, needs you, merging, done). Counts come from `epic.counts`, never recounted. */
export function statusBarFor(epics: readonly Epic[]): StatusBarItem {
  if (!epics.length) return { visible: false }
  const several = epics.length > 1
  const failed = sum(epics, (e) => e.counts.failed)
  const needs = sum(epics, needsYou)
  const merged = sum(epics, (e) => e.counts.merged)
  const total = sum(epics, (e) => e.counts.total)
  const progress = merged === total && total > 0 ? `all ${total} merged` : `${merged} of ${total} merged`
  const [tone, state] = failed
    ? (['danger', `${failed} failed`] as const)
    : needs
      ? (['warning', several ? `${needs} needs you` : `${needs} needs you · ${progress}`] as const)
      : ([merged === total && total > 0 ? 'success' : 'accent', progress] as const)
  return {
    visible: true,
    text: `${several ? `${epics.length} epics` : hash(epics[0])} · ${state}`,
    tone,
    tooltip: epics.map((e) => tooltipLine(e, several)).join('\n')
  }
}

/** Pushes the item to the host when it changed. A refused call is logged, never thrown into the poll. */
export function statusBar(orca: OrcaWorkerApi): (epics: readonly Epic[]) => Promise<void> {
  let last = ''
  return async (epics) => {
    const item = statusBarFor(epics)
    const json = JSON.stringify(item)
    if (json === last) return
    try {
      await orca.host.call('statusBar.update', { id: 'session-activity', icon: 'layers', ...item })
      last = json
    } catch (e) {
      orca.log(`statusBar: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}
