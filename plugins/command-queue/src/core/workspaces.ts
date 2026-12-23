import { existsSync } from 'node:fs'
import { normalizeSshHostId } from './ssh.ts'

export type WorkspaceInfo = {
  id: string
  name: string
  project: string | null
  path: string
  branch: string | null
  /** `local`, `ssh:<id>`, or `runtime:<id>` for a paired Orca server. */
  hostId: string
}

const clean = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')

/** Orca can leave the host out, for SSH workspaces too, so a folder that is not here belongs to an unnamed other host. */
export const workspaceHostId = (raw: string | null, path: string, exists: (path: string) => boolean = existsSync): string => {
  const id = raw?.trim()
  if (!id) return exists(path) ? 'local' : 'runtime:'
  return id === 'local' || id.startsWith('runtime:') ? id : normalizeSshHostId(id)
}

/**
 * The workspace that a task belongs to. Orca lists the workspaces of a paired server under `runtime:<id>`, and nothing
 * ties that id to our `ssh:<id>`. For those rows only the folder in the id that Orca gave the task counts, and only
 * when a single row has it: `/workspace` exists on every devcontainer.
 */
export function findWorkspace(
  rows: WorkspaceInfo[],
  hostId: string,
  cwd: string | null,
  opts?: { workspaceId?: string | null; command?: string | null },
): WorkspaceInfo | null {
  const exact = opts?.workspaceId ? rows.find((w) => w.id === opts.workspaceId) : undefined
  if (exact) return exact
  const host = hostId === 'local' ? 'local' : normalizeSshHostId(hostId)

  const inFolder = (folder: string | null | undefined): WorkspaceInfo | null => {
    if (!folder) return null
    const at = clean(folder)
    let best: WorkspaceInfo | null = null
    for (const w of rows) {
      const path = clean(w.path)
      if (w.hostId === host && (at === path || at.startsWith(`${path}/`)) && (!best || path.length > clean(best.path).length)) best = w
    }
    return best
  }

  // A wrapped command can name its folder itself: `bash -c 'cd /workspace/app && npm run check'`
  const cd = /(?:^|['"\s])cd\s+(?:'([^']+)'|"([^"]+)"|([^\s&;|'"]+))/.exec(opts?.command ?? '')
  const own = inFolder(cwd) ?? inFolder(cd?.[1] ?? cd?.[2] ?? cd?.[3])
  if (own || host === 'local') return own

  // Orca's id on that host is `<repo>::<folder>`
  const folder = opts?.workspaceId?.split('::')[1]
  const paired = folder ? rows.filter((w) => w.hostId.startsWith('runtime:') && clean(w.path) === clean(folder)) : []
  return paired.length === 1 ? paired[0]! : null
}
