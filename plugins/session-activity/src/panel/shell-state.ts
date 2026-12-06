import { atom } from 'orca'
import type { Model } from '../model/types'

/** null until the first epics.get answers. */
export const modelAtom = atom<Model | null>(null)
export const tabAtom = atom<string>('tab', 'tickets', { persist: 'plugin' })
/** An absent key means open for the first epic only. */
export const openEpicsAtom = atom<Record<string, boolean>>('open-epics', {}, { persist: 'plugin' })
export const openTicketsAtom = atom<Record<string, boolean>>('open-tickets', {}, { persist: 'plugin' })
/** Whether the Start epic form is open; not persisted, so a reload starts closed. */
export const startOpenAtom = atom<boolean>(false)
