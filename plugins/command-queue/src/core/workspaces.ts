import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { normalizeSshHostId, resolveOrcaCli } from './ssh.ts'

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

/** `main` alone says nothing in a list of many projects. */
export const workspaceLabel = (name: string, project: string | null): string =>
  project && (name === 'main' || name === 'master') ? `${project} ${name}` : name

function askOrca(args: string[], home: string): Promise<any> {
  const { command, env } = resolveOrcaCli({ home })
  return new Promise((resolve, reject) => {
    // The list of a busy server is larger than Node's own limit of 1 MB.
    execFile(command, [...args, '--json'], { timeout: 15_000, windowsHide: true, env, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      let answer: { ok?: boolean; error?: { message?: string }; result?: unknown } | null = null
      try {
        answer = JSON.parse(stdout)
      } catch {
        /* the reason is below */
      }
      if (answer?.result && answer.ok !== false) resolve(answer.result)
      else {
        const reason = answer?.error?.message ?? (stderr.trim() || (err?.killed ? 'no answer in 15 s' : err?.message) || 'no JSON answer')
        // The panel shows it, and a stack trace would fill the tab.
        reject(new Error(reason.split('\n')[0]!.slice(0, 200)))
      }
    })
  })
}

export type OrcaServer = { id: string; name: string }

/**
 * Reads the workspaces of each paired Orca server, such as the one in a devcontainer. Orca's `workspace.list` can
 * leave them out. Each server reports by itself, so one that does not answer holds up no other. Returns the servers.
 */
export async function readPairedWorkspaces(
  home: string,
  onServer: (server: OrcaServer, rows: WorkspaceInfo[] | null, error: string | null) => void,
): Promise<OrcaServer[]> {
  const servers: OrcaServer[] = (await askOrca(['environment', 'list'], home)).environments ?? []
  await Promise.all(
    servers.map(async (server) => {
      let rows: WorkspaceInfo[]
      try {
        const { worktrees } = await askOrca(['worktree', 'ps', '--limit', '1000', '--environment', server.id], home)
        rows = (worktrees as any[])
          .filter((w) => w.worktreeId && w.path && !w.isArchived)
          .map((w) => ({
            id: w.worktreeId,
            name: workspaceLabel(w.displayName || w.path, w.repo || null),
            project: w.repo || null,
            path: w.path,
            branch: w.branch?.replace(/^refs\/heads\//, '') || null,
            hostId: `runtime:${server.id}`,
          }))
      } catch (err) {
        return onServer(server, null, err instanceof Error ? err.message : String(err))
      }
      onServer(server, rows, null)
    }),
  )
  return servers
}

/**
 * One list from Orca's own rows and those of the paired servers, each id once. Orca's own list can have a paired
 * workspace too, also under another id. Tasks carry the server's id, so priority on the other row does nothing.
 */
export function mergeWorkspaceRows(own: WorkspaceInfo[], paired: WorkspaceInfo[]): WorkspaceInfo[] {
  const listed = own.filter((w) => !w.hostId.startsWith('runtime:') || !paired.some((p) => p.id === w.id || (p.hostId === w.hostId && p.path === w.path)))
  const byId = new Map<string, WorkspaceInfo>()
  for (const w of [...listed, ...paired]) if (!byId.has(w.id)) byId.set(w.id, w)
  return [...byId.values()]
}

/**
 * The workspace that a task belongs to. Orca can list the workspaces of a paired server under `runtime:<id>`, and nothing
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
