import type { OrcaWorkerApi } from 'orca/worker'
import { start } from './worker/app'
import { nodeCli } from './worker/cli'

let app: { stop(): void } | undefined

export default function activate(orca: OrcaWorkerApi): void {
  app = start(orca, { cli: nodeCli, now: Date.now })
}

export function deactivate(): void {
  app?.stop()
}
