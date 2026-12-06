import type { OrcaWorkerApi } from 'orca/worker'

export const PALETTE_TOAST = 'Session Activity: press Start epic in the Session Activity tab.'

/** The palette command: a plugin cannot open its own tab, so it opens the right sidebar and says where to pick. */
export function registerStartEpic(orca: OrcaWorkerApi): void {
  orca.commands.register('start-epic', async () => {
    // shortcut: the toggle also closes an already open sidebar and no host action selects our tab; the toast names the tab instead.
    await orca.host.call('commands.run', { action: 'sidebar.right.toggle' }).catch((e: unknown) => orca.log(`start-epic: ${e instanceof Error ? e.message : String(e)}`))
    await orca.host.call('notifications.show', { title: 'Orca', body: PALETTE_TOAST })
  })
}
