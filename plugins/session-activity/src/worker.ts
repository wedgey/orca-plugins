import type { OrcaWorkerApi } from 'orca/worker'
import { start } from './worker/app'
import { nodeCli } from './worker/cli'
import { removeSkill, syncSkill } from './worker/skill-install'

let app: { stop(): void } | undefined
let skill: { installing: Promise<void>; log(message: string): void } | undefined

export default function activate(orca: OrcaWorkerApi): void {
  app = start(orca, { cli: nodeCli, now: Date.now })
  // `orca plugin check`, `shot` and dev-watch mount this worker on the real home folder and set this variable.
  if (!process.env.ORCA_PLUGIN_CHECK_PANELS) skill = { installing: syncSkill(orca).catch(() => {}), log: (m) => orca.log(m) }
}

export async function deactivate(): Promise<void> {
  app?.stop()
  if (!skill) return
  const { installing, log } = skill
  skill = undefined
  // Orca has no uninstall hook for workers, so the skill lives only while the worker runs.
  await installing
  removeSkill({ log })
}
