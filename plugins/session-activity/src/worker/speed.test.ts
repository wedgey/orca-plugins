// The speed benchmark: `npm run bench` (SPEED_BENCH=1). Skipped in `npm test`, whose box is too loaded for timings.
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Model } from '../model/types'
import { start } from './app'
import { CliError, createCli, type Cli } from './cli'
import { fakeCli, fixture } from './fixtures'

/** Per call: this computer's orca, orca routed through a saved environment, gh's own work, a new ssh connection, and a dead environment's answer. */
const LOCAL_MS = 200
const ENV_MS = 1500
const GH_MS = 1000
const SSH_MS = 1000
const DEAD_MS = 13_000
const scale = Number(process.env.SPEED_SCALE ?? 1)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms * scale))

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
const deadAnswer = { ok: false, error: { message: 'Could not connect to the remote Orca runtime at ws://127.0.0.1:4000: the host did not answer, so anything running on it is unverifiable.' } }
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
    'orca environment list': { ok: true, result: { environments: [{ id: ENV, name: 'devbox' }, { id: 'env_dead', name: 'gone' }, { id: 'env_flaky', name: 'flaky' }] } },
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

/** `'gh' 'pr' 'list'` back to its words. */
const words = (remote: string) => [...remote.replace(/^cd '(?:[^']|'\\'')*' && /, '').matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) => m[1].replace(/'\\''/g, "'"))

/**
 * The real CLI over a fake process layer: orca costs LOCAL_MS or ENV_MS, gh costs GH_MS, and every ssh that does not ride
 * a running master pays SSH_MS to connect. A master is up SSH_MS after it is spawned. `dead(env)` answers DEAD_MS late with Orca's error.
 */
function fakeProcesses(cli: Cli, dead: (env: string | null, args: string[]) => boolean = () => false) {
  const sockets = new Set<string>()
  const masters: { pid: number; killed: boolean }[] = []
  const run = async (files: string[], args: string[]) => {
    if (files[0] === 'ssh') {
      const path = args.find((a) => a.startsWith('ControlPath='))?.slice('ControlPath='.length)
      const riding = !!path && args.includes('ControlMaster=no') && sockets.has(path)
      await sleep((riding ? 0 : SSH_MS) + GH_MS)
      return cli('gh', words(args.at(-1)!).slice(1), { environment: ENV })
    }
    const env = envOf(args)
    if (dead(env, args)) {
      await sleep(DEAD_MS)
      // runJson's answer to orca's non-zero exit.
      throw new CliError('failed', deadAnswer.error.message)
    }
    await sleep(env ? ENV_MS : files[0] === 'gh' ? GH_MS : LOCAL_MS)
    return cli(files[0] === 'gh' ? 'gh' : 'orca', args)
  }
  const spawn = (_: string, args: string[]) => {
    const path = args.find((a) => a.startsWith('ControlPath='))!.slice('ControlPath='.length)
    const child = Object.assign(new EventEmitter(), { pid: 90_000 + masters.length, killed: false, kill: () => ((child.killed = true), sockets.delete(path), child.emit('exit', null, 'SIGTERM'), true) })
    masters.push(child)
    setTimeout(() => !child.killed && sockets.add(path), SSH_MS * scale).unref()
    return child
  }
  return { real: createCli({ run, sshConfig: () => 'Host devbox\n', spawn, makeDir: () => mkdtempSync(join(tmpdir(), 'sa-bench-')) }), masters }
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
  while (!find() && performance.now() - t < 120_000) await new Promise((r) => setTimeout(r, 20))
  assert.ok(find())
  return find()!
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
/** The per-phase lines a refresh logs (`slowTickMs: 0` logs every refresh). */
const phases = (logs: readonly string[]) => logs.filter((l) => l.startsWith('slow refresh')).map((l) => l.replace('slow refresh ', ''))

async function mountApp(cli: ReturnType<typeof createCli>, storage: Record<string, unknown>, now: () => number = Date.now) {
  let app: { stop(): void } | undefined
  const module = {
    default: (orca: Parameters<typeof start>[0]) => {
      app = start(orca, { cli, now, slowTickMs: 0 } as never)
    },
    deactivate: () => {
      app?.stop()
      cli.stop()
    }
  }
  return mountWorker(module as never, { host: mockHost({ storage: storage as never, results: focusShop }), events: ['agent.status.changed', 'workspace.changed'] })
}

const event = (w: { emit: (event: never, payload: never) => Promise<unknown> }) => w.emit('agent.status.changed' as never, { workspaceId: 'ws::/w/shop', paneKey: 'p:1', state: 'working', receivedAt: Date.now() } as never)

if (process.env.SPEED_BENCH)
  test('speed: first sight of a Jira epic in a saved environment, a poll and a status-event refresh', async () => {
    const cli = fakeCli(answers())
    const { real, masters } = fakeProcesses(cli)
    let model: Model | undefined
    let w: Awaited<ReturnType<typeof mountWorker>> | undefined
    let screen = 0
    // The epic's environment is not tracked yet, so the sweep finds it and the refresh it starts shows it.
    const first = await timed(async () => {
      const t = performance.now()
      w = await mountApp(real, { environments: [ENV] })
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
      events.push(await timed(() => event(w!)))
    }
    const after = ((await w!.request('epics.get', {})) as Model).epics.find((e) => e.id === SHOP)!
    assert.equal(after.tickets.length, 6)
    assert.deepEqual(w!.refusals, [])
    console.log(`SPEED first screen ${screen} ms · first sight ${first} ms · poll ${median(polls)} ms (${polls.join(', ')}) · status event ${median(events)} ms (${events.join(', ')}) · ${cli.calls.length} calls · ${masters.length} ssh masters`)
    console.log(`SPEED phases: ${phases(w!.logs).join(' | ')}`)
    await w!.deactivate()
    assert.ok(masters.every((m) => m.killed), 'stop kills every master')
  })

if (process.env.SPEED_BENCH)
  test('speed: first sight with one untracked dead environment beside the one that holds the epic', async () => {
    const cli = fakeCli(answers())
    const { real } = fakeProcesses(cli, (env) => env === 'env_dead')
    const t = performance.now()
    const w = await mountApp(real, { environments: ['env_dead', ENV] })
    await w.request('epics.get', {})
    const screen = Math.round((performance.now() - t) / scale)
    await shown(w)
    console.log(`SPEED dead env (untracked): first screen ${screen} ms · epic shown ${Math.round((performance.now() - t) / scale)} ms`)
    await w.deactivate()
  })

if (process.env.SPEED_BENCH)
  test('speed: a tracked dead environment, on its first refresh and when each back-off ends', async () => {
    const cli = fakeCli(answers())
    const { real } = fakeProcesses(cli, (env) => env === 'env_dead')
    let skew = 0
    const t = performance.now()
    // An epic started there keeps the dead environment tracked.
    const w = await mountApp(real, { environments: ['env_dead', ENV], epics: { 'GONE-1': { startedAt: '2026-12-06T01:30:00.000Z', startedBy: 'start-epic', environment: 'env_dead' } } }, () => Date.now() + skew)
    await w.request('epics.get', {})
    const screen = Math.round((performance.now() - t) / scale)
    await shown(w)
    const ends: number[] = []
    for (const ms of [61_000, 121_000, 301_000]) {
      skew += ms
      ends.push(await timed(() => event(w)))
    }
    console.log(`SPEED dead env (tracked): first screen ${screen} ms · refresh as each back-off ends ${ends.join(', ')} ms`)
    console.log(`SPEED phases: ${phases(w.logs).join(' | ')}`)
    console.log(`SPEED logs: ${w.logs.filter((l) => l.includes('env_dead')).join(' | ')}`)
    await w.deactivate()
  })

if (process.env.SPEED_BENCH)
  test('speed: an environment whose worktree list answers but whose Jira read cannot connect', async () => {
    const base = answers()
    const cli = fakeCli({
      ...base,
      'orca worktree list': (args: string[]) =>
        envOf(args) === 'env_flaky'
          ? { ok: true, result: { worktrees: ['OPS-1', 'OPS-2'].map((k) => ({ id: `w::/w/${k}`, path: `/w/${k}`, projectId: null, linkedItems: [{ provider: 'jira', type: 'issue', identifier: k, url: `https://example.atlassian.net/browse/${k}` }] })) } }
          : (base['orca worktree list'] as (a: string[]) => unknown)(args)
    })
    const { real } = fakeProcesses(cli, (env, args) => env === 'env_flaky' && args[0] === 'jira')
    const w = await mountApp(real, { environments: ['env_flaky', ENV], epics: { 'OPS-9': { startedAt: '2026-12-06T01:30:00.000Z', startedBy: 'start-epic', environment: 'env_flaky' } } })
    const screen = await timed(() => w.request('epics.get', {}))
    await shown(w)
    const next = await timed(() => event(w))
    console.log(`SPEED linked read on a dead runtime: first screen ${screen} ms · next refresh ${next} ms`)
    console.log(`SPEED phases: ${phases(w.logs).join(' | ')}`)
    await w.deactivate()
  })
