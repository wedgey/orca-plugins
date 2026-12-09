import type { OrcaRunState } from './orca'

/**
 * The focused workspace: its context id, its `workspace.list` row id, its folder, and the environment whose Orca holds it
 * (null for this computer's, undefined while not known, which turns the folder match off).
 */
export type Focus = { workspaceId: string; rowId: string; path: string | null; env?: string | null }
/** A worktree from an environment's last list: the run that made it, the runs of the worktrees made from it (`made`), and the epics it links. */
export type Tree = { id: string | null; path: string; parent: string | null; run: string | null; made?: string[]; epics?: string[] }
/** Where a run's terminal was last seen open. */
export type Home = { env: string | null; worktreeId: string | null; path: string | null }

type Sources = {
  runs: ReadonlyMap<string, OrcaRunState>
  trees: ReadonlyMap<string | null, Tree[]>
  /** Each started epic's or run's id with the workspace it was started from. */
  starts: Iterable<[string, string | undefined]>
  /** `env|runId` to the epic its lane worktrees work. */
  lineage: ReadonlyMap<string, { epic: string }>
  /** Each run's terminals last seen open, so a run whose session closed still belongs where it ran. */
  homes: Iterable<[string, Home[]]>
}

/** Whether a worktree or terminal (by its id, else by its folder in the same environment) is the focused workspace. */
export const isFocus = (f: Focus | null, env: string | null, worktreeId: string | null | undefined, path: string | null | undefined): boolean =>
  !!f &&
  ((!!worktreeId && (worktreeId === f.workspaceId || worktreeId === f.rowId)) ||
    // An id names one worktree everywhere; the same folder may be another host's checkout, so a folder needs the environment too.
    (!!path && path === f.path && f.env !== undefined && env === f.env))

/** Where each run's coordinator and lane terminals are open now. */
export function homesOf(runs: ReadonlyMap<string, OrcaRunState>): Map<string, Home[]> {
  const out = new Map<string, Home[]>()
  for (const [id, s] of runs) {
    const env = s.environment ?? null
    const homes = [s.run.coordinator, ...s.workers.map((w) => w.terminal)]
      .map((h) => (h ? s.panes?.[h] : undefined))
      .filter((p) => !!p)
      .map((p) => ({ env, worktreeId: p.worktreeId, path: p.path }))
    if (homes.length) out.set(id, homes)
  }
  return out
}

/** The ids of the epics and issue or task runs that belong to the focused workspace; none when nothing is focused. */
export function owned(f: Focus | null, { runs, trees, starts, lineage, homes }: Sources): Set<string> {
  const mine = new Set<string>()
  if (!f) return mine
  for (const [id, workspace] of starts) if (workspace && (workspace === f.workspaceId || workspace === f.rowId)) mine.add(id)
  for (const [id, hs] of homes) if (hs.some((h) => isFocus(f, h.env, h.worktreeId, h.path))) mine.add(id)
  for (const [env, rows] of trees) {
    for (const row of rows) {
      if (!isFocus(f, env, row.id, row.path)) continue
      const parent = row.parent ? rows.find((r) => r.id === row.parent) : undefined
      for (const epic of [...(row.epics ?? []), ...(parent?.epics ?? [])]) mine.add(epic)
      const tied = row.run ? lineage.get(`${env}|${row.run}`)?.epic : undefined
      if (tied) mine.add(tied)
      // The run that made this worktree, and the runs whose lanes were made from it.
      const made = new Set([row.run, ...(row.made ?? [])])
      for (const [id, s] of runs) if (made.has(s.run.id) && (s.environment ?? null) === env) mine.add(id)
    }
  }
  return mine
}
