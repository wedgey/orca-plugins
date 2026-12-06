import { homedir } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
import { start } from './worker/app'
import { nodeCli } from './worker/cli'
import { syncSkill } from './worker/skill-install'

let app: { stop(): void } | undefined

export default function activate(orca: OrcaWorkerApi): void {
  app = start(orca, { cli: nodeCli, now: Date.now })
  // `orca plugin check`, `shot` and dev-watch mount this worker on the real home folder and set this variable.
  if (!process.env.ORCA_PLUGIN_CHECK_PANELS) void syncSkill(orca, homedir())
}

export function deactivate(): void {
  app?.stop()
}
