import { atom } from 'orca'
import type { Model } from '../model/types'
import type { FoldChoice } from './run-card/derive'

/** null until the first epics.get answers. */
export const modelAtom = atom<Model | null>(null)
export const tabAtom = atom<string>('tab', 'tickets', { persist: 'plugin' })
/** An absent key means open for the first epic only. */
export const openEpicsAtom = atom<Record<string, boolean>>('open-epics', {}, { persist: 'plugin' })
export const openTicketsAtom = atom<Record<string, boolean>>('open-tickets', {}, { persist: 'plugin' })
/** Whether an epic's merged and canceled tickets show; absent means folded, unless it has no others. */
export const openClosedAtom = atom<Record<string, boolean>>('open-closed', {}, { persist: 'plugin' })
/** An absent key means closed: a ticket's Details and a Lanes-tab row. */
export const openDetailsAtom = atom<Record<string, boolean>>('open-details', {}, { persist: 'plugin' })
export const openLanesAtom = atom<Record<string, boolean>>('open-lanes', {}, { persist: 'plugin' })
/** Whether the Start epic form is open; not persisted, so a reload starts closed. */
export const startOpenAtom = atom<boolean>(false)
/** A run card's fold, set by a press with the state it was set in; absent follows the fold rule. */
export const openRunsAtom = atom<Record<string, FoldChoice | null>>('open-runs', {}, { persist: 'plugin' })
/** Whether a run card shows its steps; absent means hidden. */
export const openStepsAtom = atom<Record<string, boolean>>('open-steps', {}, { persist: 'plugin' })
/** Whether the runs past the first two show; a reload folds them again. */
export const moreRunsAtom = atom<boolean>(false)
