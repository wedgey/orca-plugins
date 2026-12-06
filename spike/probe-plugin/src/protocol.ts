// The panel <-> worker contract for the spike #18 probe.
import type { CliResult } from './cli'
export {}

declare module 'orca' {
  interface PluginRequests {
    /** Runs gh and orca with execFile from the worker and reports what parsed. */
    'cli.probe': {
      input: { run?: string }
      output: { path: string; node: string; electron: string | null; results: CliResult[]; fallbacks: CliResult[] }
    }
  }
}
