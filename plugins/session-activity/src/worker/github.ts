import type { Checks, PullRequest, Verdict } from '../model/types'
import type { Cli } from './cli'

/** One ticket as the task manager sees it. `canceled`: closed as not done (Jira cancel/won't do, GitHub not planned or duplicate). */
export type TrackerPr = PullRequest & { createdAt: string; branch: string; verdict: Verdict | null }
/** `status` is the Jira status name; absent for GitHub. */
export type TrackerTicket = { id: string; number: number; title: string; url: string; open: boolean; canceled?: boolean; blockers: string[]; prs: TrackerPr[]; status?: string; subtasks?: TrackerSubtask[] }
/** `doing`: Jira says work on it began; GitHub has no such state. */
export type TrackerSubtask = Pick<TrackerTicket, 'id' | 'number' | 'title' | 'url' | 'open' | 'canceled' | 'status'> & { doing?: boolean }
export type TrackerEpic = { id: string; title: string; url: string; kind: 'github' | 'jira'; tickets: TrackerTicket[] }
export type OpenEpic = { id: string; title: string; ticketCount: number }
/** An issue started on its own: its open state and its linked PRs, newest first. */
/** `epic` is true when it has sub-issues, so Start takes it from the Epic tab only. */
export type TrackerIssue = { id: string; number: number; title: string; url: string; open: boolean; canceled?: boolean; epic: boolean; prs: TrackerPr[] }
export type OpenIssue = { id: string; title: string }

/** Read-only. GitLab, Linear and Jira adapters implement this too; `kind` and the id format are theirs. */
export interface TaskManager {
  readonly kind: 'github'
  /** The epic id (`owner/repo#11`) and link for an id or a link, or null when it is not this manager's. */
  parse(idOrUrl: string): { id: string; url: string } | null
  epic(id: string): Promise<TrackerEpic>
  /** The repo at `cwd` on this computer, in the epic id's form (`owner/repo`). */
  repoOf(cwd: string): Promise<string>
  /** The repo of an Orca project id (`github:owner/repo`), or null when it is not this manager's. */
  repoOfProject(projectId: string): string | null
  /** Open issues with sub-issues in `owner/repo`. */
  openEpics(repo: string): Promise<OpenEpic[]>
  issue(id: string): Promise<TrackerIssue>
  /** Open issues without sub-issues in `owner/repo`. */
  openIssues(repo: string): Promise<OpenIssue[]>
}

export const EPIC_QUERY = `query($owner: String!, $repo: String!, $n: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $n) {
      number title url state
      subIssues(first: 50) {
        nodes {
          number title url state stateReason
          blockedBy(first: 20) { nodes { number url state } }
          subIssues(first: 50) { nodes { number title url state stateReason } }
          closedByPullRequestsReferences(first: 5, includeClosedPrs: true) {
            nodes {
              number url state isDraft createdAt headRefName reviewDecision
              reviews(last: 20) { nodes { body submittedAt } }
              comments(last: 20) { nodes { body createdAt } }
              commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
                __typename ... on CheckRun { status conclusion } ... on StatusContext { state }
              } } } } } }
            }
          }
        }
      }
    }
  }
}`

const PR_FIELDS = `number url state isDraft createdAt headRefName reviewDecision
              reviews(last: 20) { nodes { body submittedAt } }
              comments(last: 20) { nodes { body createdAt } }
              commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
                __typename ... on CheckRun { status conclusion } ... on StatusContext { state }
              } } } } } }`

export const ISSUE_QUERY = `query($owner: String!, $repo: String!, $n: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $n) {
      number title url state stateReason subIssuesSummary { total }
      closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { ${PR_FIELDS} } }
    }
  }
}`

const OPEN_EPICS_QUERY = `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    issues(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { number title url subIssuesSummary { total } }
    }
  }
}`

const ISSUE_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/
const ISSUE_ID = /^([\w.-]+)\/([\w.-]+)#(\d+)$/
const PROJECT_ID = /^github:([\w.-]+\/[\w.-]+)$/

export const parseGitHubIssue = (s: string): { owner: string; repo: string; n: number; id: string; url: string } | null => {
  const m = ISSUE_URL.exec(s.trim()) ?? ISSUE_ID.exec(s.trim())
  if (!m) return null
  const [, owner, repo, n] = m
  return { owner, repo, n: Number(n), id: `${owner}/${repo}#${n}`.toLowerCase(), url: `https://github.com/${owner}/${repo}/issues/${n}` }
}

/** The line a fresh reviewer posts on the PR, as a comment or a COMMENT review (contract.md). */
const VERDICT = /^Reviewer: (reviewing|changes requested|approved)(?: · (\d+) findings?)?/m

type Gql<T> = { data?: T; errors?: { message: string }[] }
type Node<T> = { nodes: T[] }
type GhContext = { __typename: string; status?: string; conclusion?: string | null; state?: string }
type GhPr = {
  number: number
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  createdAt: string
  headRefName: string
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  reviews: Node<{ body: string; submittedAt: string | null }>
  comments: Node<{ body: string; createdAt: string }>
  commits: Node<{ commit: { statusCheckRollup: { contexts: Node<GhContext> } | null } }>
}
type GhIssue = {
  number: number
  title: string
  url: string
  state: 'OPEN' | 'CLOSED'
  stateReason?: 'COMPLETED' | 'NOT_PLANNED' | 'DUPLICATE' | 'REOPENED' | null
  blockedBy: Node<{ number: number; url: string; state: 'OPEN' | 'CLOSED' }>
  closedByPullRequestsReferences: Node<GhPr>
  subIssues?: Node<Pick<GhIssue, 'number' | 'title' | 'url' | 'state' | 'stateReason'>>
}
export type GhIssueResponse = Gql<{ repository: { issue: (Omit<GhIssue, 'blockedBy'> & { subIssuesSummary?: { total: number } }) | null } | null }>
export type GhEpicResponse = Gql<{ repository: { issue: (Omit<GhIssue, 'blockedBy' | 'closedByPullRequestsReferences' | 'subIssues'> & { subIssues: Node<GhIssue> }) | null } | null }>

const canceled = (i: Pick<GhIssue, 'state' | 'stateReason'>) => i.state === 'CLOSED' && (i.stateReason === 'NOT_PLANNED' || i.stateReason === 'DUPLICATE')

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'])

export function checksOf(contexts: GhContext[]): Checks {
  const done = contexts.filter((c) => (c.__typename === 'CheckRun' ? c.status === 'COMPLETED' : c.state !== 'PENDING' && c.state !== 'EXPECTED'))
  const failing = done.filter((c) => FAILED.has((c.__typename === 'CheckRun' ? c.conclusion : c.state) ?? '')).length
  return { done: done.length, total: contexts.length, failing, running: done.length < contexts.length }
}

export function verdictOf(pr: Pick<GhPr, 'reviews' | 'comments'>): Verdict | null {
  const posts = [
    ...pr.reviews.nodes.map((r) => ({ body: r.body, at: r.submittedAt })),
    ...pr.comments.nodes.map((c) => ({ body: c.body, at: c.createdAt }))
  ]
    .filter((p): p is { body: string; at: string } => !!p.at)
    .sort((a, b) => b.at.localeCompare(a.at))
  for (const p of posts) {
    const m = VERDICT.exec(p.body ?? '')
    if (m) return { state: m[1] as Verdict['state'], findings: m[2] ? Number(m[2]) : null }
  }
  return null
}

const REVIEW = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', REVIEW_REQUIRED: 'Review required' } as const

export function toPr(pr: GhPr): TrackerPr {
  const contexts = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []
  return {
    number: pr.number,
    url: pr.url,
    state: pr.state === 'MERGED' ? 'Merged' : pr.state === 'CLOSED' ? 'Closed' : pr.isDraft ? 'Draft' : 'Open',
    checks: checksOf(contexts),
    review: pr.reviewDecision ? REVIEW[pr.reviewDecision] : null,
    createdAt: pr.createdAt,
    branch: pr.headRefName,
    verdict: verdictOf(pr)
  }
}

/** Pure: the GraphQL answer for one epic, as the tracker side of the model. */
export function parseEpic(res: GhEpicResponse): TrackerEpic {
  if (res.errors?.length) throw new Error(res.errors[0].message)
  const issue = res.data?.repository?.issue
  if (!issue) throw new Error('Issue not found')
  const idOf = (url: string) => parseGitHubIssue(url)?.id ?? url
  return {
    id: idOf(issue.url),
    title: issue.title,
    url: issue.url,
    kind: 'github',
    tickets: issue.subIssues.nodes.map((t) => ({
      id: idOf(t.url),
      number: t.number,
      title: t.title,
      url: t.url,
      open: t.state === 'OPEN',
      canceled: canceled(t),
      blockers: t.blockedBy.nodes.filter((b) => b.state === 'OPEN').map((b) => idOf(b.url)),
      prs: t.closedByPullRequestsReferences.nodes.map(toPr).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      ...(t.subIssues?.nodes.length ? { subtasks: t.subIssues.nodes.map((s) => ({ id: idOf(s.url), number: s.number, title: s.title, url: s.url, open: s.state === 'OPEN', canceled: canceled(s) })) } : {})
    }))
  }
}

/** Pure: the GraphQL answer for one issue started on its own. */
export function parseIssue(res: GhIssueResponse): TrackerIssue {
  if (res.errors?.length) throw new Error(res.errors[0].message)
  const issue = res.data?.repository?.issue
  if (!issue) throw new Error('Issue not found')
  return {
    id: parseGitHubIssue(issue.url)?.id ?? issue.url,
    number: issue.number,
    title: issue.title,
    url: issue.url,
    open: issue.state === 'OPEN',
    canceled: canceled(issue),
    epic: (issue.subIssuesSummary?.total ?? 0) > 0,
    prs: issue.closedByPullRequestsReferences.nodes.map(toPr).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
}

type OpenIssueNode = { number: number; title: string; url: string; subIssuesSummary: { total: number } }

export function gitHub(cli: Cli): TaskManager {
  const repoOf = async (cwd: string) => ((await cli('gh', ['repo', 'view', '--json', 'nameWithOwner'], { cwd })) as { nameWithOwner: string }).nameWithOwner
  return {
    kind: 'github',
    parse: (s) => {
      const p = parseGitHubIssue(s)
      return p && { id: p.id, url: p.url }
    },
    async epic(id) {
      const p = parseGitHubIssue(id)
      if (!p) throw new Error(`Not a GitHub issue: ${id}`)
      const args = ['api', 'graphql', '-f', `query=${EPIC_QUERY}`, '-f', `owner=${p.owner}`, '-f', `repo=${p.repo}`, '-F', `n=${p.n}`]
      return parseEpic((await cli('gh', args)) as GhEpicResponse)
    },
    repoOf,
    repoOfProject: (projectId) => PROJECT_ID.exec(projectId)?.[1] ?? null,
    async openEpics(nameWithOwner) {
      return (await openOf(nameWithOwner))
        .filter((i) => i.subIssuesSummary.total > 0)
        .map((i) => ({ id: `${nameWithOwner}#${i.number}`.toLowerCase(), title: i.title, ticketCount: i.subIssuesSummary.total }))
    },
    async issue(id) {
      const p = parseGitHubIssue(id)
      if (!p) throw new Error(`Not a GitHub issue: ${id}`)
      const args = ['api', 'graphql', '-f', `query=${ISSUE_QUERY}`, '-f', `owner=${p.owner}`, '-f', `repo=${p.repo}`, '-F', `n=${p.n}`]
      return parseIssue((await cli('gh', args)) as GhIssueResponse)
    },
    async openIssues(nameWithOwner) {
      return (await openOf(nameWithOwner))
        .filter((i) => i.subIssuesSummary.total === 0)
        .map((i) => ({ id: `${nameWithOwner}#${i.number}`.toLowerCase(), title: i.title }))
    }
  }

  async function openOf(nameWithOwner: string): Promise<OpenIssueNode[]> {
    const [owner, repo] = nameWithOwner.split('/')
    const res = (await cli('gh', ['api', 'graphql', '-f', `query=${OPEN_EPICS_QUERY}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`])) as Gql<{ repository: { issues: Node<OpenIssueNode> } }>
    if (res.errors?.length) throw new Error(res.errors[0].message)
    return res.data?.repository.issues.nodes ?? []
  }
}

/** A PR with its title, for matching a Jira key in the branch or title. */
export type TitledPr = TrackerPr & { title: string }
/** A PR's cheap fields from `gh pr list`: enough to match a Jira key. */
export type PrHead = { number: number; title: string; branch: string; createdAt: string }

/** Cheap fields only: GitHub refuses checks and comments for 100 PRs of a busy repo; 200 of these read in ~2.5 s on cli/cli. */
const HEAD_LIMIT = '200'
/** 50 PRs with checks and comments took ~6.6 s on cli/cli; 25 keeps a batch well inside the 15 s an environment read gets. */
const PR_BATCH = 25

/** shortcut: the newest 200 PRs of the repo; an older ticket's PR is missed, page when a repo shows that. */
export async function listPrHeads(cli: Cli, repo: string): Promise<PrHead[]> {
  const list = (await cli('gh', ['pr', 'list', '--repo', repo, '--state', 'all', '--limit', HEAD_LIMIT, '--json', 'number,title,headRefName,createdAt'])) as {
    number: number
    title: string
    headRefName: string
    createdAt: string
  }[]
  return list.map((p) => ({ number: p.number, title: p.title, branch: p.headRefName, createdAt: p.createdAt }))
}

export const prsQuery = (numbers: number[]): string =>
  `query PullRequests($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
${numbers.map((n) => `    p${n}: pullRequest(number: ${n}) { ${PR_FIELDS} }`).join('\n')}
  }
}`

/** State, checks, review and the Reviewer line of the given PRs: one aliased GraphQL query per batch. */
export async function readPrs(cli: Cli, repo: string, heads: PrHead[]): Promise<TitledPr[]> {
  const [owner, name] = repo.split('/')
  const batches = Array.from({ length: Math.ceil(heads.length / PR_BATCH) }, (_, i) => heads.slice(i * PR_BATCH, (i + 1) * PR_BATCH))
  const read = await Promise.all(
    batches.map(async (batch) => {
      const res = (await cli('gh', ['api', 'graphql', '-f', `query=${prsQuery(batch.map((h) => h.number))}`, '-f', `owner=${owner}`, '-f', `repo=${name}`])) as Gql<{ repository: Record<string, GhPr | null> | null }>
      if (res.errors?.length) throw new Error(res.errors[0].message)
      return batch.flatMap((h) => {
        const pr = res.data?.repository?.[`p${h.number}`]
        return pr ? [{ ...toPr(pr), title: h.title }] : []
      })
    })
  )
  return read.flat()
}
