import type { OrcaWorkerApi } from 'orca/worker'
import type { Epic } from '../model/types'

export type Notice = { key: string; title: string; body?: string }

export const hash = (e: Epic) => e.id.slice(e.id.lastIndexOf('#'))

/** The host refuses a notification over these sizes, and a refused show is retried forever. */
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** One notice per event now true: a lane needing the owner, a failed ticket, a finished epic. Keys name the event, so a later poll yields the same keys. */
export function noticesFor(epics: readonly Epic[]): Notice[] {
  return epics.flatMap((e) => {
    const lanes = e.tickets.flatMap((t): Notice[] => {
      if (t.state === 'Needs you' || t.state === 'Stuck')
        return [{ key: `${e.id}|needs|${t.id}|${t.question?.askedAt ?? ''}`, title: `#${t.number} needs you · Epic ${hash(e)}`, body: t.question?.text }]
      if (t.state === 'Failed') return [{ key: `${e.id}|failed|${t.id}`, title: `#${t.number} failed · Epic ${hash(e)}`, body: t.error ?? undefined }]
      return []
    })
    const done: Notice[] = e.end === 'done' ? [{ key: `${e.id}|done`, title: `Epic ${hash(e)} is done`, body: `All ${e.counts.total} tickets are merged.` }] : []
    return [...lanes, ...done]
  })
}

/**
 * Shows each notice once, remembering shown keys in storage so a restart does not repeat them.
 * An epic that could not be read keeps its remembered keys: its tickets are missing, not resolved.
 */
export function notifier(orca: OrcaWorkerApi): (epics: readonly Epic[]) => Promise<void> {
  let seen: string[] | undefined
  const run = async (epics: readonly Epic[]): Promise<void> => {
    try {
      seen ??= ((await orca.storage.get('notified')) as string[] | null) ?? []
      const unread = new Set(epics.filter((e) => e.readError || !e.tickets.length).map((e) => e.id))
      const notices = noticesFor(epics.filter((e) => !unread.has(e.id)))
      const kept = seen.filter((k) => unread.has(k.split('|')[0]))
      const shown: string[] = []
      for (const n of notices) {
        if (!seen.includes(n.key)) {
          // A failed show is not remembered, so the next poll tries it again.
          try {
            const { delivered } = await orca.host.call('notifications.show', { title: cut(n.title, 120), ...(n.body && { body: cut(n.body, 1000) }) })
            if (delivered === false) continue
          } catch (e) {
            orca.log(`notifications: ${e instanceof Error ? e.message : String(e)}`)
            continue
          }
        }
        shown.push(n.key)
      }
      const next = [...kept, ...shown]
      if (JSON.stringify(next) !== JSON.stringify(seen)) {
        seen = next
        await orca.storage.set('notified', next)
      }
    } catch (e) {
      orca.log(`notifications: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  // Calls queue, so a slow show never overlaps the next poll's and repeats a toast.
  let chain: Promise<void> = Promise.resolve()
  return (epics) => (chain = chain.then(() => run(epics)))
}
