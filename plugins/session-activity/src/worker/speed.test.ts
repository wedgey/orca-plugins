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
    'orca worktree list': onEnv({ ok: true, result: { worktrees: [{ path: '/w/shop', projectId: 'github:acme/shop', linkedItems: [{ provider: 'jira', type: 'issue', identifier: SHOP, url: SHOP_URL }] }] } }),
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
    const first = await timed(async () => {
      w = await mountWorker(module as never, { host: mockHost({ storage: { environments: [ENV] } }), events: ['agent.status.changed'] })
      model = (await w.request('epics.get', {})) as Model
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
    console.log(`SPEED first sight ${first} ms · poll ${median(polls)} ms (${polls.join(', ')}) · status event ${median(events)} ms (${events.join(', ')}) · ${cli.calls.length} calls · logs: ${JSON.stringify(w!.logs)}`)
    await w!.deactivate()
  })
