import { atom, plugin, set, update } from 'orca'
import type { PanelContext } from 'orca'
import type { Model } from '../../model/types'

export type Phase = 'idle' | 'starting' | 'nopick' | 'error'
/** `open` lets the form stay open on its own, which a check frame needs because it cannot press the header button. */
export type Form = { open: boolean; epicId: string; notes: string; phase: Phase; error: string; since?: number }
export const blank: Form = { open: false, epicId: '', notes: '', phase: 'idle', error: '' }
export const formAtom = atom<Form>('start-form', blank, { persist: 'plugin' })

export type OpenEpic = { id: string; title: string; ticketCount: number }
/** null while the list loads. */
export type OpenList = { epics: OpenEpic[]; running: string[]; repo?: string } | { error: string; reason: string } | null
export const listAtom = atom<OpenList>(null)
/** undefined until settings.skill answers; null when no skill is set. */
export const skillAtom = atom<string | null | undefined>(undefined)

const STARTING_MS = 120_000

export function loadList(): void {
  set(listAtom, null)
  plugin.request('epics.open', {}).then(
    (out) => {
      set(listAtom, out)
      // A start the closed panel lost may have gone through: the epic is running now, so the form is done.
      if ('running' in out) update(formAtom, (f) => (f.phase === 'starting' && out.running.includes(f.epicId) ? blank : f))
    },
    (e: unknown) => set(listAtom, { error: 'failed', reason: e instanceof Error ? e.message : String(e) })
  )
}

export function setupStartEpic(ctx: PanelContext): void {
  // A closed panel loses the in-flight start, so a stale or already-shown start must not stay "starting".
  update(formAtom, (f) => (f.phase === 'starting' && f.since !== undefined && Date.now() - f.since > STARTING_MS ? { ...f, phase: 'idle' as const } : f))
  ctx.subscriptions.push(
    plugin.on('epics.changed', (model: Model) =>
      update(formAtom, (f) => (model.epics.some((e) => e.id === f.epicId && e.hasOrchestrator && e.end === 'running') && (f.phase === 'starting' || f.phase === 'error') ? blank : f))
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

export async function startEpic(f: Form, epicId: string, onOpenChange: (open: boolean) => void): Promise<void> {
  if (inflight) return
  if (!epicId) return void set(formAtom, { ...f, phase: 'nopick' })
  const since = (lastSince = Math.max(Date.now(), lastSince + 1))
  inflight = since
  // open is saved so a reloaded panel still shows the start; startOpenAtom is not saved.
  set(formAtom, { ...f, open: true, epicId, phase: 'starting', error: '', since })
  const out = await plugin.request('epic.start', f.notes.trim() ? { epicId, notes: f.notes.trim() } : { epicId }, { timeoutMs: STARTING_MS }).catch((e: unknown) => ({
    error: 'launch_failed' as const,
    reason: e instanceof Error ? e.message : String(e)
  }))
  update(formAtom, (cur) => {
    if (cur.since !== since) return cur
    if ('started' in out) return blank
    return { ...f, open: true, epicId, phase: 'error' as const, error: out.error === 'launch_failed' ? `The orchestrator session didn't open: ${out.reason}` : out.reason }
  })
  // The guard is the start's own token: a model post may have blanked the form already, and the card must still close.
  if (inflight !== since) return
  inflight = 0
  if ('started' in out) onOpenChange(false)
}
