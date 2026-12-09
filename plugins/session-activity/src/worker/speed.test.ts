// The speed benchmark: `npm run bench` (SPEED_BENCH=1). Skipped in `npm test`, whose box is too loaded for timings.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Model } from '../model/types'
import { start } from './app'
import type { Cli } from './cli'
import { fakeCli, fixture } from './fixtures'

/** Per call: this computer's orca, a call routed through a saved environment, and gh on top of either. */
const LOCAL_MS = 200
const ENV_MS = 1500
const GH_MS = 1000
const scale = Number(process.env.SPEED_SCALE ?? 1)

const ENV = 'env_ssh'
/** The epic's worktree, focused: a workspace on the SSH host. */
const SHOP_WT = 'repo9::/w/shop'
const focusShop = {
  'workspace.readContext': { workspaceId: SHOP_WT, branch: 'main', displayName: 'shop', terminals: [] },
  'workspace.list': { workspaces: [{ id: SHOP_WT, kind: 'worktree', name: 'shop', path: '/w/shop', branch: 'main', hostId: 'ssh:devbox' }], truncated: false }
}
const SHOP = 'SHOP-40'
const SHOP_URL = 'https://example.atlassian.net/browse/SHOP-40'
const envOf = (args: string[]) => (args.includes('--environment') ? args[args.indexOf('--environment') + 1] : null)
const empty = { ok: true, result: { runs: [], worktrees: [], terminals: [] } }
const children = Array.from({ length: 6 }, (_, i) => ({
  key: `SHOP-4${i + 1}`,
  title: `Child ${i + 1}`,
  url: `https://example.atlassian.net/browse/SHOP-4${i + 1}`,
  issueType: { name: 'Story' },
  status: { name: 'In Progress', categoryKey: 'indeterminate' }
}))

/** One saved environment: a worktree linked to the Jira epic SHOP-40 (6 children, 2 matching PRs) and a run of it with 2 tasks. */
function answers(): Record<string, unknown> {
  const runs = fixture('orca-run-list-full.json')
  runs.result.runs = [{ ...runs.result.runs[0], objective: `${SHOP_URL} Checkout rework` }]
  const tasks = fixture('orca-task-list-full.json')
  const task = tasks.result.tasks[0]
  tasks.result.tasks = [1, 2].map((n) => ({ ...task, id: `task_${n}`, task_title: `SHOP-4${n} Child ${n}`, dispatch_id: `ctx_${n}` }))
  const workers = fixture('orca-worker-list-asking.json')
  const worker = workers.result.workers[0]
  workers.result.workers = [1, 2].map((n) => ({ ...worker, dispatchId: `ctx_${n}`, taskId: `task_${n}`, attention: [] }))
  const prs = fixture('gh-prs-by-number.json')
  const onEnv = (value: unknown) => (args: string[]) => (envOf(args) === ENV ? value : empty)
  return {
    'orca orchestration run-list': onEnv(runs),
    'orca terminal list': onEnv(fixture('orca-terminal-list.json')),
    'orca orchestration task-list': tasks,
    'orca orchestration worker-list': workers,
    'orca orchestration inbox': { ok: true, result: { messages: [] } },
    'orca orchestration worker-show': fixture('orca-worker-show-full.json'),
    'orca agent list': onEnv(fixture('orca-agent-list.json')),
    'orca worktree list': onEnv({ ok: true, result: { worktrees: [{ id: SHOP_WT, path: '/w/shop', projectId: 'github:acme/shop', linkedItems: [{ provider: 'jira', type: 'issue', identifier: SHOP, url: SHOP_URL }] }] } }),
    'orca worktree show': (args: string[]) => (envOf(args) === ENV ? { ok: true, result: { worktree: { projectId: 'github:acme/shop' } } } : { ok: false, error: { message: 'selector_not_found' } }),
    'orca environment list': { ok: true, result: { environments: [{ id: ENV }] } },
    'orca jira issue': fixture('orca-jira-issue-epic.json'),
    'orca jira search': { ok: true, result: children },
    'gh pr list': [
      { number: 71, title: 'Coupon field', headRefName: 'feat/shop-41-coupon-field', createdAt: '2026-12-08T10:00:00Z' },
      { number: 70, title: 'SHOP-42: tax line', headRefName: 'wip', createdAt: '2026-12-07T09:00:00Z' },
      { number: 69, title: 'Unrelated', headRefName: 'feat/other', createdAt: '2026-12-06T09:00:00Z' }
    ],
    'gh api graphql -f query=query PullRequests': { data: { repository: { p71: prs.data.repository.p71, p70: prs.data.repository.p70 } } }
  }
}

function slow(cli: Cli): Cli {
  return async (tool, args, options) => {
    const ms = (args.includes('--environment') || options?.environment ? ENV_MS : LOCAL_MS) + (tool === 'gh' ? GH_MS : 0)
    await new Promise((r) => setTimeout(r, ms * scale))
    return cli(tool, args, options)
  }
}

const timed = async (go: () => Promise<unknown>) => {
  const t = performance.now()
  await go()
  return Math.round((performance.now() - t) / scale)
}
/** The first posted model that shows the epic with all its tickets. */
async function shown(w: Awaited<ReturnType<typeof mountWorker>>): Promise<Model> {
  const find = () => w.posts.map((p) => p.payload as Model).find((m) => m?.epics?.some((e) => e.id === SHOP && e.tickets.length === 6))
  const t = performance.now()
  while (!find() && performance.now() - t < 60_000) await new Promise((r) => setTimeout(r, 20))
  assert.ok(find())
  return find()!
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

if (process.env.SPEED_BENCH)
  test('speed: first sight of a Jira epic in a saved environment, a poll and a status-event refresh', async () => {
    const cli = fakeCli(answers())
    let app: { stop(): void } | undefined
    const module = {
      default: (orca: Parameters<typeof start>[0]) => {
        app = start(orca, { cli: slow(cli), now: Date.now })
      },
      deactivate: () => app?.stop()
    }
    let model: Model | undefined
    let w: Awaited<ReturnType<typeof mountWorker>> | undefined
    let screen = 0
    // The epic's environment is not tracked yet, so the sweep finds it and the refresh it starts shows it.
    const first = await timed(async () => {
      const t = performance.now()
      w = await mountWorker(module as never, { host: mockHost({ storage: { environments: [ENV] }, results: focusShop }), events: ['agent.status.changed', 'workspace.changed'] })
      await w.request('epics.get', {})
      screen = Math.round((performance.now() - t) / scale)
      model = await shown(w)
    })
    const epic = model!.epics.find((e) => e.id === SHOP)!
    assert.equal(epic.tickets.length, 6)
    assert.deepEqual(epic.tickets.flatMap((t) => t.prs.map((p) => p.number)).sort(), [70, 71])
    assert.equal(epic.readError, null)
    const polls: number[] = []
    const events: number[] = []
    for (let i = 0; i < 3; i++) {
      polls.push(await timed(() => w!.request('epics.refresh', {})))
      events.push(await timed(() => w!.emit('agent.status.changed', { workspaceId: 'ws::/w/shop', paneKey: 'p:1', state: 'working', receivedAt: Date.now() })))
    }
    const after = ((await w!.request('epics.get', {})) as Model).epics.find((e) => e.id === SHOP)!
    assert.equal(after.tickets.length, 6)
    assert.deepEqual(w!.refusals, [])
    console.log(`SPEED first screen ${screen} ms · first sight ${first} ms · poll ${median(polls)} ms (${polls.join(', ')}) · status event ${median(events)} ms (${events.join(', ')}) · ${cli.calls.length} calls · logs: ${JSON.stringify(w!.logs)}`)
    await w!.deactivate()
  })

if (process.env.SPEED_BENCH)
  test('speed: first sight with one untracked dead environment beside the one that holds the epic', async () => {
    const cli = fakeCli(answers())
    const live = slow(cli)
    // A host that never answers: every read through it waits out the worker's own timeout.
    const dead: Cli = (tool, args, options) => (envOf(args) === 'env_dead' || options?.environment === 'env_dead' ? new Promise(() => {}) : live(tool, args, options))
    let app: { stop(): void } | undefined
    const module = {
      default: (orca: Parameters<typeof start>[0]) => {
        app = start(orca, { cli: dead, now: Date.now })
      },
      deactivate: () => app?.stop()
    }
    const t = performance.now()
    const w = await mountWorker(module as never, { host: mockHost({ storage: { environments: ['env_dead', ENV] }, results: focusShop }), events: ['agent.status.changed', 'workspace.changed'] })
    await w.request('epics.get', {})
    const screen = Math.round(performance.now() - t)
    await shown(w)
    console.log(`SPEED dead env: first screen ${screen} ms · epic shown ${Math.round(performance.now() - t)} ms · logs: ${JSON.stringify(w.logs)}`)
    await w.deactivate()
  })
