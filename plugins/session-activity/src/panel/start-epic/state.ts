import { atom, plugin, set, update } from 'orca'
import type { PanelContext } from 'orca'
import type { Model } from '../../model/types'

export type Kind = 'epic' | 'issue' | 'task'
/** `nopick` is the tab's empty-field error; `invalid` the worker's refusal of the pick, shown on the field; `error` a failed launch, above Start. */
export type Phase = 'idle' | 'starting' | 'nopick' | 'invalid' | 'error'
/**
 * `open` lets the form stay open on its own, which a check frame needs because it cannot press the header button.
 * Each tab keeps its own value. `tab`, `issueId` and `text` are absent on a form saved before the tabs, so read them through `tabOf`.
 */
export type Form = { open: boolean; tab?: Kind; epicId: string; issueId?: string; text?: string; notes: string; phase: Phase; error: string; since?: number }
export const blank: Form = { open: false, tab: 'epic', epicId: '', issueId: '', text: '', notes: '', phase: 'idle', error: '' }
export const formAtom = atom<Form>('start-form', blank, { persist: 'plugin' })
export const tabOf = (f: Form): Kind => f.tab ?? 'epic'

export type OpenEpic = { id: string; title: string; ticketCount: number }
export type OpenIssue = { id: string; title: string }
type Failed = { error: string; reason: string }
/** null while the list loads. */
export type OpenList = { epics: OpenEpic[]; running: string[]; repo?: string } | Failed | null
export type IssueList = { issues: OpenIssue[]; running: string[]; repo?: string } | Failed | null
export const listAtom = atom<OpenList>(null)
export const issuesAtom = atom<IssueList>(null)
/** undefined until settings.skill answers; null when no skill is set. */
export const skillAtom = atom<string | null | undefined>(undefined)

const STARTING_MS = 120_000
const failed = (e: unknown): Failed => ({ error: 'failed', reason: e instanceof Error ? e.message : String(e) })

/** A start the closed panel lost may have gone through: once its epic or issue runs, the form is done. */
const settled = (running: string[], id: (f: Form) => string | undefined) =>
  update(formAtom, (f) => (f.phase === 'starting' && running.includes(id(f) ?? '') ? blank : f))

export function loadEpics(): void {
  set(listAtom, null)
  plugin.request('epics.open', {}).then(
    (out) => {
      set(listAtom, out)
      if ('running' in out) settled(out.running, (f) => (tabOf(f) === 'epic' ? f.epicId : undefined))
    },
    (e: unknown) => set(listAtom, failed(e))
  )
}

export function loadIssues(): void {
  set(issuesAtom, null)
  plugin.request('issues.open', {}).then(
    (out) => {
      set(issuesAtom, out)
      if ('running' in out) settled(out.running, (f) => (tabOf(f) === 'issue' ? f.issueId : undefined))
    },
    (e: unknown) => set(issuesAtom, failed(e))
  )
}

export function loadList(): void {
  loadEpics()
  loadIssues()
}

export function setupStartEpic(ctx: PanelContext): void {
  // A closed panel loses the in-flight start, so a stale or already-shown start must not stay "starting".
  update(formAtom, (f) => (f.phase === 'starting' && f.since !== undefined && Date.now() - f.since > STARTING_MS ? { ...f, phase: 'idle' as const } : f))
  ctx.subscriptions.push(
    plugin.on('epics.changed', (model: Model) =>
      update(formAtom, (f) => {
        if (f.phase !== 'starting' && f.phase !== 'error') return f
        const tab = tabOf(f)
        const epicRuns = tab === 'epic' && model.epics.some((e) => e.id === f.epicId && e.hasOrchestrator && e.end === 'running')
        const issueRuns = tab === 'issue' && (model.runs ?? []).some((r) => r.id === f.issueId && r.hasSession)
        return epicRuns || issueRuns ? blank : f
      })
    )
  )
  loadList()
  plugin.request('settings.skill', {}).then(
    (out) => ctx.signal.aborted || set(skillAtom, out.skill),
    () => ctx.signal.aborted || set(skillAtom, null)
  )
}

let inflight = 0
let lastSince = 0
/** A Cancel or a reopened form drops the answer of the start still on its way. */
export const resetStart = () => void (inflight = 0)

/** The request a tab's Start sends; null when its field is empty. */
function requestOf(f: Form, picked: string) {
  const notes = f.notes.trim() ? { notes: f.notes.trim() } : {}
  switch (tabOf(f)) {
    case 'epic':
      return picked ? () => plugin.request('epic.start', { epicId: picked, ...notes }, { timeoutMs: STARTING_MS }) : null
    case 'issue':
      return picked ? () => plugin.request('run.start', { kind: 'issue', issueId: picked, ...notes }, { timeoutMs: STARTING_MS }) : null
    case 'task': {
      const text = (f.text ?? '').trim()
      return text ? () => plugin.request('run.start', { kind: 'task', text, ...notes }, { timeoutMs: STARTING_MS }) : null
    }
  }
}

/** Starts the open tab's pick: `epic.start` for an epic, `run.start` for an issue or a task. `picked` is the Select's value. */
export async function startEpic(f: Form, picked: string, onOpenChange: (open: boolean) => void): Promise<void> {
  if (inflight) return
  const go = requestOf(f, picked)
  if (!go) return void set(formAtom, { ...f, phase: 'nopick' })
  const tab = tabOf(f)
  const pick = tab === 'epic' ? { epicId: picked } : tab === 'issue' ? { issueId: picked } : {}
  const since = (lastSince = Math.max(Date.now(), lastSince + 1))
  inflight = since
  // open is saved so a reloaded panel still shows the start; startOpenAtom is not saved.
  set(formAtom, { ...f, ...pick, open: true, phase: 'starting', error: '', since })
  const out = await go().catch((e: unknown) => ({ error: 'launch_failed' as const, reason: e instanceof Error ? e.message : String(e) }))
  update(formAtom, (cur) => {
    if (cur.since !== since) return cur
    if ('started' in out) return blank
    const invalid = out.error === 'invalid_issue' || out.error === 'invalid_task'
    const error = tab === 'epic' && out.error === 'launch_failed' ? `The orchestrator session didn't open: ${out.reason}` : out.reason
    return { ...f, ...pick, open: true, phase: invalid ? ('invalid' as const) : ('error' as const), error }
  })
  // The guard is the start's own token: a model post may have blanked the form already, and the card must still close.
  if (inflight !== since) return
  inflight = 0
  if ('started' in out) onOpenChange(false)
}
