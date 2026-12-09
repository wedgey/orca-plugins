import type { OrcaWorkerApi } from 'orca/worker'
import { start } from './worker/app'
import { createCli, reapMasters } from './worker/cli'
import { removeSkill, syncSkill } from './worker/skill-install'

let app: { stop(): void } | undefined
let cli: ReturnType<typeof createCli> | undefined
let skill: { installing: Promise<void>; log(message: string): void } | undefined

export default function activate(orca: OrcaWorkerApi): void {
  // Never against the shared /tmp from a test run or `orca plugin check`.
  if (!process.env.ORCA_PLUGIN_CHECK_PANELS && !process.env.NODE_TEST_CONTEXT) void reapMasters()
  cli = createCli()
  app = start(orca, { cli, now: Date.now })
  // `orca plugin check`, `shot` and dev-watch mount this worker on the real home folder and set this variable.
  if (!process.env.ORCA_PLUGIN_CHECK_PANELS) skill = { installing: syncSkill(orca).catch(() => {}), log: (m) => orca.log(m) }
}

export async function deactivate(): Promise<void> {
  app?.stop()
  cli?.stop()
  if (!skill) return
  const { installing, log } = skill
  skill = undefined
  // Orca has no uninstall hook for workers, so deactivate removes the skill.
  await installing
  removeSkill({ log })
}
