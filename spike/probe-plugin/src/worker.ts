// Spike #18 probe worker: can the worker run gh and orca with execFile on the user's PATH?
import type { OrcaWorkerApi } from 'orca/worker'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runJson } from './cli'

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('cli.probe', async ({ run }) => {
    const scope = run ? ['--run', run] : []
    return {
      path: process.env.PATH ?? '',
      node: process.versions.node,
      electron: process.versions.electron ?? null,
      results: await Promise.all([
        runJson('gh', ['api', 'repos/wedgey/orca-plugins/issues/11/sub_issues']),
        runJson('orca', ['orchestration', 'task-list', ...scope, '--json']),
        runJson('orca', ['orchestration', 'worker-list', ...scope, '--json']),
        runJson('orca', ['orchestration', 'gate-list', ...scope, '--json']),
        runJson('orca', ['agent', 'list', '--json']),
      ]),
      // The retries the decision names for an ENOENT on a GUI PATH; ENOENT here just means that path is absent.
      fallbacks: await Promise.all([
        runJson(join(homedir(), '.orca/cli/bin/orca'), ['agent', 'list', '--json']),
        runJson('/opt/homebrew/bin/gh', ['api', 'rate_limit']),
        runJson('/usr/local/bin/gh', ['api', 'rate_limit']),
      ]),
    }
  })
}
