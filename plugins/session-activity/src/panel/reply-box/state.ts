import { atom } from 'orca'

export type ReplyStatus = 'draft' | 'sending' | 'failed' | 'empty' | 'sent'
/** `askedAt` is the question this reply answers, so a later question on the same ticket starts a fresh box. */
export type ReplyRecord = { status: ReplyStatus; text: string; at: number; askedAt: string }

/** Persisted so a typed reply survives a reload; a stale `sending` is read as a draft (see `modeOf`). */
export const repliesAtom = atom<Record<string, ReplyRecord>>('replies', {}, { persist: 'plugin' })
