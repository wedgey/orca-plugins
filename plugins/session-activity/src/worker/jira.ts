import type { Cli } from './cli'
import type { PrHead, TitledPr, TrackerEpic } from './github'
import { orca } from './orca'

const KEY = /^[A-Z][A-Z0-9_]*-\d+$/
const BROWSE = /^(https?:\/\/[^/\s]+)\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)(?=$|[/?#])/

/** A Jira key (`SHOP-40`): no `#`, `/` or `:`, so it never clashes with `owner/repo#n` or `task:` ids. */
export const isJiraKey = (id: string): boolean => KEY.test(id)

/** Only a browse link counts: a bare key in a run objective is not an epic link. */
export function parseJiraUrl(s: string): { id: string; url: string } | null {
  const m = BROWSE.exec(s.trim())
  if (!m) return null
  const id = m[2].toUpperCase()
  return { id, url: `${m[1]}/browse/${id}` }
}

/** The key as a whole token, any case: `CPDI-736` is not in `cpdi-7363-login`. `_` counts as a break, so `\b` will not do. */
export const keyIn = (key: string, text: string): boolean => new RegExp(`(?<![A-Za-z0-9])${key}(?![A-Za-z0-9])`, 'i').test(text)

/** A ticket's bare number in a branch (`feat/7363-seed-demo`), between `/`, `-`, `_` or the ends: not `feat/17363-x`, `fix/73630`, or another key such as `feat/OPS-7363`. */
export const numberIn = (n: string, branch: string): boolean => new RegExp(`(?<=^|[/_-])(?<![A-Za-z][A-Za-z0-9_]*-)${n}(?=$|[/_-])`).test(branch)

type JiraIssue = { key: string; title: string; url: string; issueType?: { name?: string }; status?: { name?: string; categoryKey?: string } }

/** A done-category status name that says the work was not done. */
const NOT_DONE = /cancel|won['’]?t (do|fix)|declined|rejected|duplicate|obsolete/i

const fromJira = (e: unknown): Error => Object.assign(e instanceof Error ? e : new Error(String(e)), { source: 'jira' as const })

/** The linked issue and its children, or null when it is neither an Epic nor has children. Tickets have no PRs yet: see `withPrs`. */
export async function jiraEpic(cli: Cli, key: string): Promise<TrackerEpic | null> {
  const [issue, children] = await Promise.all([
    orca(cli, ['jira', 'issue', key]) as Promise<JiraIssue>,
    // shortcut: an epic's first 100 children only; page when an epic has more.
    orca(cli, ['jira', 'search', `parent = ${key}`, '--limit', '100']) as Promise<JiraIssue[]>
  ]).catch((e) => {
    throw fromJira(e)
  })
  if (issue?.issueType?.name !== 'Epic' && !children?.length) return null
  return {
    id: issue.key,
    title: issue.title,
    url: issue.url,
    kind: 'jira',
    tickets: (children ?? []).map((c) => ({
      id: c.key,
      number: Number(c.key.slice(c.key.lastIndexOf('-') + 1)),
      title: c.title,
      url: c.url,
      open: c.status?.categoryKey !== 'done',
      canceled: c.status?.categoryKey === 'done' && NOT_DONE.test(c.status.name ?? ''),
      blockers: [],
      prs: [],
      ...(c.status?.name ? { status: c.status.name } : {})
    }))
  }
}

/** A PR is a ticket's when its branch or title names the key, or its branch holds the bare number. */
export const prMatches = (key: string, pr: Pick<PrHead, 'branch' | 'title'>): boolean =>
  keyIn(key, pr.branch) || keyIn(key, pr.title) || numberIn(key.slice(key.lastIndexOf('-') + 1), pr.branch)

/** Pure: each ticket gets the PRs whose branch or title names its key, or whose branch holds its bare number, newest first. */
export function withPrs(epic: TrackerEpic, prs: TitledPr[]): TrackerEpic {
  return {
    ...epic,
    tickets: epic.tickets.map((t) => ({
      ...t,
      prs: prs
        .filter((p) => prMatches(t.id, p))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ title: _, ...p }) => p)
    }))
  }
}
