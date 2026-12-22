// src/worker/app.ts
import { existsSync as existsSync2 } from "node:fs";

// src/model/types.ts
var isRunEvent = (e) => "runId" in e;

// src/worker/start-epic.ts
var PALETTE_TOAST = "Session Activity: press Start in the Session Activity tab.";
function registerStartEpic(orca2) {
  orca2.commands.register("start-epic", async () => {
    await orca2.host.call("commands.run", { action: "sidebar.right.toggle" }).catch((e) => orca2.log(`start-epic: ${e instanceof Error ? e.message : String(e)}`));
    await orca2.host.call("notifications.show", { title: "Orca", body: PALETTE_TOAST });
  });
}

// src/worker/activity.ts
var MAX_EVENTS = 200;
var snap = (e) => Object.fromEntries(
  e.tickets.map((t) => [
    t.id,
    { state: t.state, started: t.startedAt !== null, prs: t.prs.map((p) => p.number), verdict: t.verdict ? `${t.verdict.state}\xB7${t.verdict.findings}` : null }
  ])
);
function diffActivity(prev, epics, at) {
  const events = [];
  const next = {};
  for (const e of epics) {
    next[e.id] = snap(e);
    const before = prev[e.id];
    if (!before) {
      events.push({ type: "Epic started", epicId: e.id, ticketId: null, at: e.startedAt ?? at });
      continue;
    }
    for (const t of e.tickets) {
      const was = before[t.id];
      const now = next[e.id][t.id];
      const add = (type, detail) => events.push({ type, epicId: e.id, ticketId: t.id, at, ...detail && { detail } });
      if (now.started && !was?.started) add("Lane started");
      const opened = t.prs.find((p) => !was?.prs.includes(p.number));
      if (opened) add("PR opened", { pr: { number: opened.number, url: opened.url } });
      if (now.verdict && now.verdict !== (was?.verdict ?? null)) add("Reviewer verdict", { verdict: t.verdict });
      if (t.state !== was?.state) {
        if (t.state === "Needs you") add("Needs you");
        if (t.state === "Merged") add("Merged", t.prs[0] ? { pr: { number: t.prs[0].number, url: t.prs[0].url } } : void 0);
        if (t.state === "Canceled") add("Canceled");
        if (t.state === "Failed" && t.retry.count >= 1) add("Failed after retry", { retry: { count: t.retry.count, max: t.retry.max } });
      }
    }
  }
  for (const id of Object.keys(prev)) if (!next[id]) next[id] = prev[id];
  return { events: events.reverse(), next };
}
var appendActivity = (log, events) => [...events, ...log].slice(0, MAX_EVENTS);

// src/model/count.ts
function countEpic(tickets, cap) {
  const n = (s) => tickets.filter((t) => t.state === s).length;
  return {
    merged: n("Merged"),
    // A canceled ticket is no longer work: out of the total, so the rest merged ends the epic.
    total: tickets.length - n("Canceled"),
    mergeReady: n("Merge-ready"),
    needsYou: n("Needs you"),
    stuck: n("Stuck"),
    failed: n("Failed"),
    activeLanes: tickets.filter((t) => t.holdsLane).length,
    cap
  };
}

// src/worker/cli.ts
import { execFile, spawn as nodeSpawn } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var CliError = class extends Error {
  /** `exit`: the process's exit code (ssh's own failures are 255); `command`: the remote command an ssh read ran. */
  constructor(code, message3, detail = {}) {
    super(message3);
    this.code = code;
    this.detail = detail;
  }
  code;
  detail;
};
var candidates = (tool) => tool === "orca" ? ["orca", join(homedir(), ".orca/cli/bin/orca")] : ["gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh"];
var run = (file, args, cwd) => new Promise(
  (resolve) => execFile(file, args, { cwd, maxBuffer: 16 << 20, timeout: 3e4 }, (err, stdout, stderr) => {
    if (!err) return resolve({ ok: true, stdout });
    const code = err.code;
    resolve({ ok: false, enoent: code === "ENOENT", message: err.killed ? `${file} timed out` : String(stderr || stdout || err.message).trim(), ...typeof code === "number" && { exit: code } });
  })
);
var RATE_LIMIT = /rate limit/i;
async function runJson(files, args, cwd) {
  if (cwd && !existsSync(cwd)) throw new CliError("failed", `Folder not found on this computer: ${cwd}`);
  for (const file of files) {
    const ran = await run(file, args, cwd);
    if (!ran.ok && ran.enoent) continue;
    if (!ran.ok) {
      const orcaError = tryJson(ran.message);
      const message3 = orcaError?.error?.message ?? ran.message.split("\n")[0];
      throw new CliError(RATE_LIMIT.test(ran.message) ? "rate_limited" : "failed", message3, { exit: ran.exit });
    }
    const json = tryJson(ran.stdout);
    if (json === void 0) throw new CliError("failed", `${file} ${args[0]}: output is not JSON`);
    return json;
  }
  throw new CliError("not_found", `CLI not found: tried ${files.join(", ")}`);
}
var tryJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
};
var quote = (word) => `'${word.replace(/'/g, `'\\''`)}'`;
var remoteCommand = (argv, cwd) => (cwd ? `cd ${quote(cwd)} && ` : "") + argv.map(quote).join(" ");
function sshAlias(name, config) {
  const lower = name.toLowerCase();
  let current = [];
  const hosts = [];
  for (const raw of config.split(/\r?\n/)) {
    const [key, ...rest] = raw.replace(/#.*$/, "").trim().split(/\s+/);
    if (/^match$/i.test(key)) current = [];
    else if (/^host$/i.test(key)) {
      current = rest.filter((a) => a && !/[*?![\]]/.test(a));
      hosts.push(...current.map((alias2) => ({ alias: alias2 })));
    } else if (/^hostname$/i.test(key) && rest[0]) for (const h of hosts.filter((h2) => current.includes(h2.alias))) h.hostName ??= rest[0];
  }
  const hit = hosts.find((h) => h.alias.toLowerCase() === lower) ?? hosts.find((h) => h.hostName?.toLowerCase() === lower);
  const alias = hit?.alias ?? name;
  return /^[\w.@:%+=,~-]+$/.test(alias) && !alias.startsWith("-") ? alias : null;
}
var readSshConfig = () => {
  try {
    return readFileSync(join(homedir(), ".ssh", "config"), "utf8");
  } catch {
    return "";
  }
};
var SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "LogLevel=ERROR"];
var MASTER_OPTIONS = ["-M", "-N", "-T", "-o", "ControlPersist=no", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", ...SSH_OPTIONS];
var MASTER_RETRY_MS = 5e3;
var MAX_MASTER_RETRY_MS = 3e5;
var MASTER_HELD_MS = 6e4;
var SSH_FAILED = 255;
var CONTROL_ROOT = "/tmp";
var CONTROL_PREFIX = "sa-ssh-";
var controlDir = () => mkdtempSync(join(CONTROL_ROOT, CONTROL_PREFIX));
var ORPHAN_MS = 864e5;
var pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
var exitMaster = (socket) => new Promise((resolve) => execFile("ssh", ["-O", "exit", "-o", `ControlPath=${socket}`, "orphan"], { timeout: 5e3 }, () => resolve()));
async function reapMasters({ root = CONTROL_ROOT, alive = pidAlive, exit = exitMaster, now = Date.now } = {}) {
  let names = [];
  try {
    names = readdirSync(root).filter((n) => n.startsWith(CONTROL_PREFIX));
  } catch {
    return;
  }
  const uid = process.getuid?.();
  await Promise.all(
    names.map(async (name) => {
      const dir = join(root, name);
      try {
        const stat = lstatSync(dir);
        if (!stat.isDirectory() || uid !== void 0 && stat.uid !== uid || (stat.mode & 511) !== 448) return;
        const pidFile = join(dir, "pid");
        const pid = lstatSync(pidFile, { throwIfNoEntry: false })?.isFile() ? Number(readFileSync(pidFile, "utf8")) || null : null;
        if (pid ? alive(pid) : now() - stat.mtimeMs < ORPHAN_MS) return;
        const sockets = readdirSync(dir).map((f) => join(dir, f)).filter((f) => lstatSync(f).isSocket());
        await Promise.all(sockets.map((f) => exit(f).catch(() => {
        })));
        rmSync(dir, { recursive: true, force: true });
      } catch {
      }
    })
  );
}
var HOST_ORCA = ["sh", "-c", 'PATH="$PATH:$HOME/.orca/cli/bin" exec orca "$@"', "orca"];
function createCli({
  run: run2 = runJson,
  sshConfig = readSshConfig,
  spawn = nodeSpawn,
  now = Date.now,
  makeDir = controlDir
} = {}) {
  const aliases = /* @__PURE__ */ new Map();
  const aliasOf = (environment) => {
    if (!aliases.has(environment)) {
      const found = (async () => {
        const listed = await run2(candidates("orca"), ["environment", "list", "--json"]);
        const name = listed?.result?.environments?.find((e) => e.id === environment)?.name;
        if (!name) throw new CliError("failed", `Orca has no saved environment ${environment}`);
        const alias = sshAlias(name, sshConfig());
        if (!alias) throw new CliError("failed", `No SSH host for the Orca environment "${name}"`);
        return alias;
      })();
      aliases.set(environment, found);
      found.catch(() => aliases.delete(environment));
    }
    return aliases.get(environment);
  };
  let dir;
  let stopped = false;
  const masters = /* @__PURE__ */ new Map();
  const socketOf = (alias) => {
    if (stopped) return null;
    if (dir === void 0) {
      try {
        dir = makeDir();
        writeFileSync(join(dir, "pid"), String(process.pid));
        process.once("exit", stop);
      } catch {
        dir = null;
      }
    }
    if (!dir) return null;
    let m = masters.get(alias);
    if (!m) masters.set(alias, m = { path: join(dir, String(masters.size)), child: null, exits: 0, next: 0 });
    if (!m.child && now() >= m.next) {
      const master = m;
      rmSync(master.path, { force: true });
      const child = spawn("ssh", ["-o", `ControlPath=${master.path}`, ...MASTER_OPTIONS, "--", alias], { stdio: "ignore" });
      const started = now();
      master.child = child;
      const gone = () => {
        if (master.child !== child) return;
        master.child = null;
        master.exits = now() - started >= MASTER_HELD_MS ? 1 : master.exits + 1;
        master.next = now() + Math.min(MASTER_RETRY_MS * 2 ** (master.exits - 1), MAX_MASTER_RETRY_MS);
      };
      child.on("exit", gone);
      child.on("error", gone);
    }
    return m.path;
  };
  function stop() {
    stopped = true;
    process.off("exit", stop);
    for (const m of masters.values()) m.child?.kill();
    masters.clear();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  async function overSsh(environment, argv, cwd) {
    let alias = environment;
    const command = argv.slice(0, 3).join(" ");
    try {
      alias = await aliasOf(environment);
      const oneShot = [...SSH_OPTIONS, "-o", "ControlMaster=no", "--", alias, remoteCommand(argv, cwd)];
      const path = socketOf(alias);
      try {
        return await run2(["ssh"], path ? ["-o", `ControlPath=${path}`, ...oneShot] : oneShot);
      } catch (e) {
        if (!(e instanceof CliError) || e.detail.exit !== SSH_FAILED) throw e;
        return await run2(["ssh"], oneShot);
      }
    } catch (e) {
      if (!(e instanceof CliError)) throw e;
      throw new CliError(e.code === "rate_limited" ? "rate_limited" : "failed", e.code === "not_found" ? `${e.message} (needed to reach ${alias})` : `${alias}: ${e.message}`, { exit: e.detail.exit, command });
    }
  }
  const cli2 = (tool, args, options) => options?.environment ? overSsh(options.environment, [...tool === "orca" ? HOST_ORCA : [tool], ...args], options.cwd) : run2(candidates(tool), args, options?.cwd);
  return Object.assign(cli2, { stop });
}

// src/worker/orca.ts
var isoOf = (s) => s ? new Date(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`).toISOString() : null;
async function orca(cli2, args) {
  const out = await cli2("orca", [...args, "--json"]);
  if (out?.ok === false) throw new CliError("failed", out.error?.message ?? `orca ${args.join(" ")} failed`);
  return out?.result;
}
var PROBE_MS = 5e3;
var within = (ms, p) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new CliError("failed", "timed out")), ms).unref?.())]);
var selectorOf = (workspaceId) => workspaceId.startsWith("identity:") ? workspaceId : `id:${workspaceId}`;
async function locate(cli2, workspaceId, probeMs = PROBE_MS, skip = () => false) {
  const selector = selectorOf(workspaceId);
  const show = async (environment) => {
    const { worktree } = await orca(cli2, ["worktree", "show", "--worktree", selector, ...environment ? ["--environment", environment] : []]);
    return { projectId: worktree?.projectId ?? null, environment };
  };
  try {
    return await show(null);
  } catch (local) {
    const listed = await orca(cli2, ["environment", "list"]).catch(() => null);
    const ids = (listed?.environments ?? []).map((e) => e.id).filter((id) => !skip(id));
    return Promise.any(ids.map((id) => within(probeMs, show(id)))).catch(() => {
      throw local;
    });
  }
}
async function readLinks(cli2) {
  const { worktrees } = await orca(cli2, ["worktree", "list"]);
  const runsOf = /* @__PURE__ */ new Map();
  for (const w of worktrees) {
    const run2 = w.lineage?.orchestrationRunId;
    const parent = w.lineage?.parentWorktreeId ?? w.parentWorktreeId;
    if (run2 && parent) runsOf.set(parent, /* @__PURE__ */ new Set([...runsOf.get(parent) ?? [], run2]));
  }
  return worktrees.filter((w) => !w.isArchived).map((w) => {
    const items = (w.linkedItems ?? []).filter((i) => i?.provider === "github" && i.type === "issue").map((i) => i.number);
    const jira = [...new Map(
      [...w.linkedItems ?? [], w.linkedWorkItem].filter((i) => i?.provider === "jira").map((i) => ({ key: String(i.identifier ?? i.jiraIdentifier ?? /\/browse\/([^/?#]+)/.exec(i.url ?? "")?.[1] ?? "").toUpperCase(), url: i.url ?? "" })).filter((j) => j.key).map((j) => [j.key, j])
    ).values()];
    return {
      id: w.id ?? null,
      path: w.path,
      projectId: w.projectId ?? null,
      issues: [.../* @__PURE__ */ new Set([w.linkedIssue, ...items])].filter(Number.isInteger),
      jira,
      runs: [...runsOf.get(w.id) ?? []],
      parent: w.lineage?.parentWorktreeId ?? w.parentWorktreeId ?? null,
      run: w.lineage?.orchestrationRunId ?? null,
      task: w.lineage?.taskId ?? null,
      identity: w.identity?.key ?? null,
      instanceId: w.instanceId ?? w.identity?.instanceId ?? null,
      address: w.address?.worktree ?? null
    };
  });
}
var links = (l) => l.issues.length > 0 || l.jira.length > 0;
async function readRuns(cli2) {
  const { runs } = await orca(cli2, ["orchestration", "run-list", "--full"]);
  return runs.map((r) => ({ id: r.id, objective: r.objective ?? "", coordinator: r.coordinator_handle ?? null, createdAt: isoOf(r.created_at) }));
}
async function readTerminalList(cli2) {
  const { terminals } = await orca(cli2, ["terminal", "list"]);
  const list = terminals;
  return {
    last: Object.fromEntries(list.map((t) => [t.handle, t.lastOutputAt ?? 0])),
    panes: Object.fromEntries(
      list.map((t) => [
        t.handle,
        { paneKey: t.tabId && t.leafId ? `${t.tabId}:${t.leafId}` : null, worktreeId: t.worktreeId ?? null, path: t.worktreePath ?? null, branch: t.branch?.replace(/^refs\/heads\//, "") ?? null, agent: t.agentIdentity ?? null }
      ])
    )
  };
}
async function readAgents(cli2) {
  const { agents } = await orca(cli2, ["agent", "list"]);
  return Object.fromEntries(
    agents.filter((a) => a.paneKey).map((a) => [a.paneKey, { state: a.state ?? "", message: a.lastAssistantMessage ?? null, updatedAt: a.updatedAt ?? null }])
  );
}
var parseJson = (s) => {
  try {
    return typeof s === "string" ? JSON.parse(s) : s ?? {};
  } catch {
    return {};
  }
};
var LANE_MOVED_ON = /* @__PURE__ */ new Set(["status", "worker_done", "question"]);
function asksOf(messages) {
  const answered = (q, dispatchId) => messages.some((m) => m.id !== q.id && m.thread_id === (q.thread_id ?? q.id) && m.to_handle === `dispatch:${dispatchId}`);
  const movedOn = (dispatchId, at) => messages.some((m) => LANE_MOVED_ON.has(m.type) && m.from_handle === `dispatch:${dispatchId}` && isoOf(m.created_at) > at);
  return messages.flatMap((m) => {
    const p = parseJson(m.payload);
    const at = isoOf(m.created_at);
    if (m.type === "question" && p.dispatchId) return answered(m, p.dispatchId) ? [] : [{ kind: "question", id: m.id, dispatchId: p.dispatchId, text: p.question ?? m.body ?? "", at }];
    if (m.type === "escalation" && p.approval?.approvalId) {
      const s = p.approval.summary ?? {};
      const text = [s.title, s.detail].filter(Boolean).join(" ");
      const open = p.approval.state === "open" && !movedOn(p.dispatchId, at);
      return [{ kind: "approval", id: m.id, dispatchId: p.dispatchId, approvalId: p.approval.approvalId, open, text, at }];
    }
    return [];
  });
}
function dispatchOf(show) {
  const e = show?.worker?.startOptions?.launch?.effective;
  return {
    profile: e?.agent ? { agent: e.agent, model: e.model ?? null, effort: e.effort ?? null } : null,
    dispatchedAt: isoOf(show?.dispatch?.dispatchedAt),
    paneKey: show?.dispatch?.assigneePaneKey ?? null,
    failure: show?.dispatch?.lastFailure ?? show?.dispatch?.terminationReason ?? null
  };
}
var tasksOf = (t) => t.tasks.map((x) => ({
  id: x.id,
  title: x.task_title ?? "",
  spec: x.spec ?? "",
  status: x.status,
  result: x.result ?? null,
  dispatchId: x.dispatch_id ?? null,
  parentId: x.parent_id ?? x.parentId ?? null,
  deps: (() => {
    const d = parseJson(x.deps);
    return Array.isArray(d) ? d.map(String) : [];
  })(),
  createdAt: isoOf(x.created_at)
}));
var readTasks = async (cli2, runId) => tasksOf(await orca(cli2, ["orchestration", "task-list", "--run", runId, "--full"]));
async function readRun(cli2, run2, terminals, cache) {
  const scope = ["--run", run2.id];
  const [t, w, inbox] = await Promise.all([
    orca(cli2, ["orchestration", "task-list", ...scope, "--full"]),
    orca(cli2, ["orchestration", "worker-list", ...scope]),
    orca(cli2, ["orchestration", "inbox", ...scope, "--full"])
  ]);
  const workers = w.workers.map((x) => ({
    dispatchId: x.dispatchId,
    taskId: x.taskId,
    live: x.liveness === "live",
    attention: x.attention ?? [],
    terminal: x.terminal ?? null
  }));
  const keyOf2 = (x) => x.dispatchId + (x.live ? "" : ":final");
  const read = await Promise.all(
    workers.map(async (x) => {
      let d = cache.get(keyOf2(x));
      if (!d) {
        const show = await orca(cli2, ["orchestration", "worker-show", "--dispatch", x.dispatchId, "--full"]);
        d = dispatchOf(show);
        const status = show?.dispatch?.status;
        if (x.live || status !== "dispatched" && (status !== "failed" || d.failure)) cache.set(keyOf2(x), d);
      }
      return [x.dispatchId, d];
    })
  );
  const dispatches = Object.fromEntries(read);
  return {
    run: run2,
    tasks: tasksOf(t),
    workers,
    dispatches,
    asks: asksOf(inbox.messages ?? []),
    terminals
  };
}

// src/worker/jira.ts
var KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
var BROWSE = /^(https?:\/\/[^/\s]+)\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)(?=$|[/?#])/;
var isJiraKey = (id) => KEY.test(id);
function parseJiraUrl(s) {
  const m = BROWSE.exec(s.trim());
  if (!m) return null;
  const id = m[2].toUpperCase();
  return { id, url: `${m[1]}/browse/${id}` };
}
var keyIn = (key, text) => new RegExp(`(?<![A-Za-z0-9])${key}(?![A-Za-z0-9])`, "i").test(text);
var numberIn = (n, branch) => new RegExp(`(?<=^|[/_-])(?<![A-Za-z][A-Za-z0-9_]*-)${n}(?=$|[/_-])`).test(branch);
var NOT_DONE = /cancel|won['’]?t (do|fix)|declined|rejected|duplicate|obsolete/i;
var fromJira = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { source: "jira" });
var fieldsOf = (c) => ({
  id: c.key,
  number: Number(c.key.slice(c.key.lastIndexOf("-") + 1)),
  title: c.title,
  url: c.url,
  open: c.status?.categoryKey !== "done",
  canceled: c.status?.categoryKey === "done" && NOT_DONE.test(c.status.name ?? ""),
  ...c.status?.name ? { status: c.status.name } : {}
});
var SUBTASKS_MS = 1e4;
var IS_SUBTASK = /^sub-?task$/i;
async function jiraSubtasks(cli2, tickets) {
  const parents = tickets.filter((t) => !IS_SUBTASK.test(t.issueType?.name ?? "")).map((t) => t.key);
  const byParent = /* @__PURE__ */ new Map();
  if (!parents.length) return byParent;
  try {
    const rows = await within(SUBTASKS_MS, orca(cli2, ["jira", "search", `parent in (${parents.join(", ")})`, "--limit", "100"])) ?? [];
    for (const r of rows) {
      const parent = r.parent?.key;
      if (parent) byParent.set(parent, [...byParent.get(parent) ?? [], { ...fieldsOf(r), doing: r.status?.categoryKey === "indeterminate" }]);
    }
    return byParent;
  } catch {
    return null;
  }
}
async function jiraEpic(cli2, key) {
  const [issue, children] = await Promise.all([
    orca(cli2, ["jira", "issue", key]),
    // shortcut: an epic's first 100 children only; page when an epic has more.
    orca(cli2, ["jira", "search", `parent = ${key}`, "--limit", "100"])
  ]).catch((e) => {
    throw fromJira(e);
  });
  if (issue?.issueType?.name !== "Epic" && !children?.length) return null;
  const subtasks = await jiraSubtasks(cli2, children ?? []);
  return {
    id: issue.key,
    title: issue.title,
    url: issue.url,
    kind: "jira",
    tickets: (children ?? []).map((c) => ({
      ...fieldsOf(c),
      blockers: [],
      prs: [],
      ...subtasks ? { subtasks: subtasks.get(c.key) ?? [] } : {}
    }))
  };
}
var keepSubtasks = (epic, before) => ({
  ...epic,
  tickets: epic.tickets.map((t) => t.subtasks ? t : { ...t, subtasks: before?.tickets.find((b) => b.id === t.id)?.subtasks })
});
var prMatches = (key, pr) => keyIn(key, pr.branch) || keyIn(key, pr.title) || numberIn(key.slice(key.lastIndexOf("-") + 1), pr.branch);
function withPrs(epic, prs) {
  return {
    ...epic,
    tickets: epic.tickets.map((t) => ({
      ...t,
      prs: prs.filter((p) => prMatches(t.id, p)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(({ title: _, ...p }) => p)
    }))
  };
}

// src/worker/focus.ts
var isFocus = (f, env, worktreeId, path) => !!f && (!!worktreeId && (worktreeId === f.workspaceId || worktreeId === f.rowId) || // An id names one worktree everywhere; the same folder may be another host's checkout, so a folder needs the environment too.
!!path && path === f.path && f.env !== void 0 && env === f.env);
var sameIdentity = (workspaceId, row) => workspaceId.startsWith("identity:") && (!!row.identity && workspaceId === `identity:${row.identity}` || !!row.address && workspaceId === row.address || !!row.instanceId && workspaceId.slice(workspaceId.lastIndexOf(":") + 1) === row.instanceId);
function resolved(f, trees) {
  if (f.env !== void 0 && f.path) return f;
  for (const [env, rows] of trees) {
    const row = rows.find((r) => sameIdentity(f.workspaceId, r));
    if (row) return f.env === void 0 ? { ...f, path: row.path, env } : { ...f, path: f.path ?? row.path };
  }
  return f;
}
function homesOf(runs) {
  const out = /* @__PURE__ */ new Map();
  for (const [id, s] of runs) {
    const env = s.environment ?? null;
    const homes = [s.run.coordinator, ...s.workers.map((w) => w.terminal)].map((h) => h ? s.panes?.[h] : void 0).filter((p) => !!p).map((p) => ({ env, worktreeId: p.worktreeId, path: p.path }));
    if (homes.length) out.set(id, homes);
  }
  return out;
}
function owned(f, { runs, trees, starts, lineage, homes }) {
  const mine = /* @__PURE__ */ new Set();
  if (!f) return mine;
  f = resolved(f, trees);
  for (const [id, workspace] of starts) if (workspace && (workspace === f.workspaceId || workspace === f.rowId)) mine.add(id);
  for (const [id, hs] of homes) if (hs.some((h) => isFocus(f, h.env, h.worktreeId, h.path))) mine.add(id);
  for (const [env, rows] of trees) {
    for (const row of rows) {
      if (!isFocus(f, env, row.id, row.path) && !sameIdentity(f.workspaceId, row)) continue;
      const parent = row.parent ? rows.find((r) => r.id === row.parent) : void 0;
      for (const epic of [...row.epics ?? [], ...parent?.epics ?? []]) mine.add(epic);
      const tied = row.run ? lineage.get(`${env}|${row.run}`)?.epic : void 0;
      if (tied) mine.add(tied);
      const made = /* @__PURE__ */ new Set([row.run, ...row.made ?? []]);
      for (const [id, s] of runs) if (made.has(s.run.id) && (s.environment ?? null) === env) mine.add(id);
    }
  }
  return mine;
}

// src/worker/spaces.ts
var STATE = { working: "Working", waiting: "Needs you", blocked: "Needs you", done: "Idle" };
var PR_STATE = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };
var RANK = { "Needs you": 0, Working: 1, Idle: 2 };
var ORCA_PROMPT = /^You (are working inside Orca|have \d+ orchestration)/;
var iso = (ms) => typeof ms === "number" && ms > 0 ? new Date(ms).toISOString() : null;
var TITLE_MAX = 300;
var oneLine = (s, max = TITLE_MAX) => {
  const t = typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
  return !t ? null : t.length > max ? `${t.slice(0, max).trimEnd()}\u2026` : t;
};
function agentOf(a) {
  const state = STATE[a?.state];
  if (!state || a.hasLivePty === false) return null;
  const said = a.programStatus?.state === "working" ? oneLine(a.programStatus.message, 100) : null;
  return {
    state,
    agent: a.agentType ?? "agent",
    title: oneLine(a.taskTitle) ?? oneLine(a.conversationName) ?? (ORCA_PROMPT.test(a.prompt ?? "") ? null : oneLine(a.prompt, 100)),
    step: state === "Working" ? said ?? oneLine(a.toolName) : null,
    message: state === "Needs you" ? oneLine(a.lastAssistantMessage) : null,
    since: iso(a.stateStartedAt),
    terminal: a.address ?? null,
    paneKey: a.paneKey ?? null
  };
}
function prOf(p) {
  const state = PR_STATE[p?.state];
  if (!state || !p.url) return null;
  const c = p.checksSummary ?? {};
  return {
    number: p.number,
    url: p.url,
    title: oneLine(p.title),
    state,
    review: null,
    checks: { done: c.passed ?? 0, total: c.total ?? 0, failing: c.failed ?? 0, running: (c.pending ?? 0) > 0 }
  };
}
var keyOf = (item) => item?.identifier ?? item?.jiraIdentifier ?? null;
function issueOf(w) {
  const item = [...w.linkedItems ?? [], w.linkedWorkItem].find((i) => i?.type === "issue");
  if (item && (keyOf(item) || item.number)) return { label: keyOf(item) ?? `#${item.number}`, title: oneLine(item.title), url: item.url ?? null };
  const number = w.linkedIssue || w.linkedGitLabIssue;
  const label = number ? `#${number}` : w.linkedLinearIssue;
  return label ? { label: String(label), title: null, url: null } : null;
}
async function readSpaces(cli2, env) {
  const { worktrees } = await orca(cli2, ["worktree", "ps", "--limit", "1000"]);
  return worktrees.filter((w) => !w.isArchived).map((w) => ({
    env,
    id: w.worktreeId,
    repoId: w.repoId ?? null,
    name: w.displayName || w.path,
    path: w.path,
    branch: w.branch?.replace(/^refs\/heads\//, "") || null,
    parent: w.parentWorktreeId ?? null,
    run: null,
    identity: w.identity?.key ?? null,
    instanceId: w.worktreeInstanceId ?? w.identity?.instanceId ?? null,
    address: w.address?.worktree ?? null,
    issue: issueOf(w),
    linked: [w.linkedIssue, ...(w.linkedItems ?? []).filter((i) => i?.type === "issue").map((i) => keyOf(i) ?? i.number)].filter(Boolean),
    pr: prOf(w.linkedPR),
    agents: (w.agents ?? []).map(agentOf).filter((a) => a !== null),
    lastOutputAt: w.lastOutputAt ?? w.lastActivityAt ?? null
  }));
}
var topAgent = (agents) => [...agents].sort((a, b) => RANK[a.state] - RANK[b.state] || (b.since ?? "").localeCompare(a.since ?? ""))[0] ?? null;
var inTitle = (t, text) => isJiraKey(t.id) ? keyIn(t.id, text) : new RegExp(`#${t.number}(?!\\d)|^\\s*${t.number}:`).test(text);
var inBranch = (t, text) => {
  if (isJiraKey(t.id)) return keyIn(t.id, text);
  const at = t.number > 99 ? "(?<![\\w.])" : "(?:^|/)(?:issue-?|gh-?|ticket-?)?";
  return new RegExp(`${at}${t.number}(?![\\w.])`).test(text);
};
function named(tickets, text, names = inTitle) {
  if (!text) return null;
  const all = tickets.filter((t) => names(t, text));
  return all.length < 2 ? all[0] ?? null : all.find((t) => names(t, text.trim().split(/\s+/)[0])) ?? null;
}
function ticketFor(space, tickets, taskTitle) {
  return tickets.find((t) => space.linked.some((l) => isJiraKey(t.id) ? String(l).toUpperCase() === t.id : l === t.number)) ?? named(tickets, taskTitle) ?? tickets.find((t) => t.prs.some((p) => p.number === space.pr?.number || !!space.branch && p.branch === space.branch)) ?? named(tickets, space.branch, inBranch) ?? named(tickets, space.pr?.title);
}
function familyOf(focus, spaces) {
  if (!focus) return [];
  const same = [(r) => r.id === focus.workspaceId || r.id === focus.rowId, (r) => sameIdentity(focus.workspaceId, r), (r) => isFocus(focus, r.env, r.id, r.path)];
  const all = [...spaces.values()].flat();
  const root = same.map((is) => all.find(is)).find(Boolean);
  if (!root) return [];
  const rows = spaces.get(root.env) ?? [];
  const out = [root];
  for (let i = 0; i < out.length; i++) out.push(...rows.filter((r) => r.parent === out[i].id && !out.includes(r)));
  return out;
}
var agentNow = ({ terminal: _, paneKey: __, ...a }) => a;
var spaceKey = (s) => `${s.env ?? ""}|${s.id}`;
var prNow = (pr) => {
  if (!pr) return null;
  const { title: _, ...rest } = pr;
  return rest;
};
function workspaceOf(s, focused, shownIn) {
  const top = topAgent(s.agents);
  return {
    id: spaceKey(s),
    title: s.issue?.title ?? top?.title ?? s.pr?.title ?? s.name,
    name: s.name,
    branch: s.branch,
    focused,
    shownIn,
    issue: s.issue,
    pr: prNow(s.pr),
    agent: top && agentNow(top),
    agents: s.agents.length,
    lastActivityAt: iso(s.lastOutputAt)
  };
}

// src/worker/build.ts
var STUCK_MS = 30 * 6e4;
var MAX_RETRIES = 1;
var lastActivity = (run2, worker) => worker.terminal && run2.terminals[worker.terminal] || null;
var TICKET_IN_TITLE = /#(\d+)|^\s*(\d+):/;
var PROFILE_LINE = /^profile:\s*(\S+)\s*·\s*(\S+)\s*·\s*(\S+)/m;
var plannedProfile = (spec) => {
  const m = PROFILE_LINE.exec(spec);
  return m ? { agent: m[1], model: m[2], effort: m[3] } : null;
};
function laneState({ ticket, task, tries, live, needsYou: needsYou2, idleMs, unread }) {
  if (ticket.canceled && !ticket.prs.some((p) => p.state === "Merged")) return "Canceled";
  if (!ticket.open || ticket.prs.find((p) => p.state !== "Closed")?.state === "Merged") return "Merged";
  if (task?.status === "failed" && tries > MAX_RETRIES) return "Failed";
  if (needsYou2) return "Needs you";
  if (live && idleMs !== null && idleMs > STUCK_MS) return "Stuck";
  const pr = ticket.prs.find((p) => p.state === "Open" || p.state === "Draft");
  if (pr?.state === "Open") return reviewState(pr);
  if (live) return "Running";
  if (pr) return "PR open";
  if (task?.status === "completed") return "In review";
  if (unread) return "Unknown";
  return ticket.blockers.length ? "Blocked" : "Queued";
}
function reviewState(pr) {
  const approved = pr.verdict ? pr.verdict.state === "approved" : pr.review === "Approved";
  const green = pr.checks.failing === 0 && !pr.checks.running;
  if (approved && green) return "Merge-ready";
  const inReview = pr.verdict ? pr.verdict.state !== "approved" : pr.review === "Changes requested";
  return inReview ? "In review" : "PR open";
}
var currentAsks = (run2, worker) => run2.asks.filter((a) => a.dispatchId === worker.dispatchId).sort((a, b) => b.at.localeCompare(a.at));
var APPROVAL_SLACK_MS = 1e4;
var pastApproval = (run2, worker, at) => {
  const pane = run2.dispatches[worker.dispatchId]?.paneKey;
  const agent = pane ? run2.agents?.[pane] : void 0;
  if (!agent) return false;
  return agent.state !== "waiting" && agent.state !== "blocked" || (agent.updatedAt ?? 0) > Date.parse(at) + APPROVAL_SLACK_MS;
};
function questionOf(run2, worker) {
  const mine = currentAsks(run2, worker);
  const coordinatorLive = !!run2.run.coordinator && run2.run.coordinator in run2.terminals;
  if (!coordinatorLive && worker.attention.includes("input")) {
    const q = mine.find((a) => a.kind === "question");
    if (q) return { text: q.text, askedAt: q.at, replySupported: run2.run.coordinator !== null };
  }
  const seen = /* @__PURE__ */ new Set();
  for (const a of mine) {
    if (a.kind !== "approval" || seen.has(a.approvalId)) continue;
    seen.add(a.approvalId);
    if (a.open && worker.live && !pastApproval(run2, worker, a.at)) return { text: a.text, askedAt: a.at, replySupported: false };
  }
  return null;
}
var isTry = (w) => !w.attention.includes("interruption");
function laneOf(run2, ticket) {
  const mine = isJiraKey(ticket.id) ? (title) => keyIn(ticket.id, title) : (title) => {
    const m = TICKET_IN_TITLE.exec(title);
    return Number(m?.[1] ?? m?.[2]) === ticket.number;
  };
  const top = run2.tasks.filter((x) => !x.parentId && mine(x.title));
  const task = top.find((x) => mine(x.title.trim().split(/\s+/)[0])) ?? top[0] ?? run2.tasks.find((x) => mine(x.title)) ?? null;
  const at = (w) => run2.dispatches[w.dispatchId]?.dispatchedAt ?? "";
  const all = task ? run2.workers.filter((w) => w.taskId === task.id).sort((a, b) => at(a).localeCompare(at(b))) : [];
  const tries = all.filter(isTry);
  const worker = all.find((w) => w.dispatchId === task?.dispatchId) ?? tries.at(-1) ?? all.at(-1) ?? null;
  return { task, tries, worker, first: all[0] ?? null };
}
var STEP_STATE = { pending: "To do", ready: "To do", dispatched: "Doing", completed: "Done", blocked: "Blocked", failed: "Failed" };
function subtaskState(s, task, working) {
  if (s.canceled) return "Canceled";
  if (!s.open) return "Done";
  const step = task && STEP_STATE[task.status] || "To do";
  return step === "To do" && (working || s.doing) ? "Doing" : step;
}
function buildSubtask(s, run2, work) {
  const working = !!work?.agent && work.agent.state !== "Idle";
  return { id: s.id, title: s.title, url: s.url, state: subtaskState(s, run2 && laneOf(run2, s).task, working), pr: work?.pr ?? null, ...s.status ? { status: s.status } : {} };
}
function buildTicket(t, run2, sessions, now, works, unread) {
  const work = works?.get(t.id);
  const { task, tries, worker, first } = run2 ? laneOf(run2, t) : { task: null, tries: [], worker: null, first: null };
  const at = (w) => run2?.dispatches[w.dispatchId]?.dispatchedAt ?? "";
  const dispatch = worker && run2?.dispatches[worker.dispatchId];
  const agent = work?.agent ?? null;
  const asks = agent?.state === "Needs you" ? { text: agent.message ?? "The session is waiting for you.", askedAt: agent.since ?? new Date(now).toISOString(), replySupported: false } : null;
  const question = (run2 && worker ? questionOf(run2, worker) : null) ?? asks;
  const beside = !!agent && agent.terminal !== worker?.terminal;
  const own = run2 && worker ? lastActivity(run2, worker) : null;
  const lastOut = Math.max(own ?? 0, (beside || agent && !own ? work.lastOutputAt : 0) ?? 0) || null;
  const live = !!worker?.live || !!agent && agent.state !== "Idle";
  const planned = task ? plannedProfile(task.spec) : null;
  const state = laneState({ unread, ticket: t, task, tries: tries.length, live, needsYou: !!question, idleMs: lastOut === null ? null : now - lastOut });
  const firstFailure = tries.length ? run2?.dispatches[tries[0].dispatchId]?.failure ?? null : null;
  const stoppedEarly = task?.status === "dispatched" && !tries[0]?.live && !!firstFailure;
  const firstFailed = tries.length > 1 || tries.length === 1 && (task?.status === "failed" || stoppedEarly);
  const firstError = !firstFailed ? null : tries.length === 1 && task?.status === "failed" ? task.result ?? firstFailure ?? "Failed" : firstFailure ?? "Failed";
  return {
    id: t.id,
    number: t.number,
    title: t.title,
    url: t.url,
    state,
    profile: dispatch?.profile ?? planned,
    planned: !dispatch?.profile && !!planned,
    retry: {
      count: Math.max(0, tries.length - 1),
      max: MAX_RETRIES,
      firstProfile: tries.length > 1 ? run2?.dispatches[tries[0].dispatchId]?.profile ?? null : null,
      firstError
    },
    prs: t.prs.map(({ number, url, state: state2, checks, review }) => ({ number, url, state: state2, checks, review })),
    verdict: t.prs.find((p) => p.state !== "Closed")?.verdict ?? null,
    blockers: t.blockers,
    branch: t.prs[0]?.branch ?? null,
    startedAt: first ? at(first) || null : null,
    lastActivityAt: lastOut ? new Date(lastOut).toISOString() : null,
    error: state === "Failed" ? task?.result || "Failed" : null,
    hasSession: !!agent?.terminal || !!worker && (!!worker.terminal && worker.terminal in run2.terminals || !!dispatch?.paneKey && sessions.has(dispatch.paneKey)),
    holdsLane: live,
    question,
    agent: agent && agentNow(agent),
    ...t.status ? { status: t.status } : {},
    ...t.subtasks?.length ? { subtasks: t.subtasks.map((s) => buildSubtask(s, run2, works?.get(s.id))) } : {}
  };
}
function buildEpic({ tracker, run: run2, stored, sessions, now, cap, lastReadAt, readError, work, unread = false }) {
  const tickets = tracker.tickets.map((t) => buildTicket(t, run2, sessions, now, work, unread));
  const counts = countEpic(tickets, cap);
  const hasOrchestrator = !!run2?.run.coordinator && run2.run.coordinator in run2.terminals;
  const mergeReady = tickets.filter((t) => t.state === "Merge-ready");
  const failed = tickets.find((t) => t.state === "Failed");
  const settled = counts.activeLanes === 0;
  const end = counts.total > 0 && counts.merged === counts.total ? "done" : settled && failed ? "failed" : settled && counts.mergeReady > 0 && counts.merged + counts.mergeReady === counts.total ? "merge-ready" : run2 && !hasOrchestrator ? "stopped" : "running";
  return {
    id: tracker.id,
    title: tracker.title,
    url: tracker.url,
    source: { kind: tracker.kind },
    counts,
    startedAt: stored?.startedAt ?? run2?.run.createdAt ?? null,
    startedBy: stored?.startedBy ?? (run2 ? "prompt" : null),
    hasOrchestrator,
    end,
    mergeReadyPrs: mergeReady.flatMap((t) => {
      const pr = t.prs.find((p) => p.state === "Open");
      return pr ? [{ number: pr.number, url: pr.url, ticketId: t.id }] : [];
    }),
    failed: failed ? { ticketId: failed.id } : null,
    lastReadAt,
    readError,
    tickets
  };
}

// src/worker/contract-copy.ts
var CONTRACT = "# Epic contract\n\nYou are the orchestrator of one epic. The Session Activity panel reads Orca and the task manager to show the owner where every ticket stands, so follow these rules exactly: the panel only sees what they produce.\n\n## Run and tasks\n\n1. Read the epic and its sub-issues. Each sub-issue is one ticket. Read each ticket's \"Blocked by\" links. A ticket's own sub-issues (subtasks in Jira) are its subtasks: they are part of its one task and lane, never tasks of their own.\n2. Create one run for the epic: `orca orchestration run-create --objective \"<epic link> <epic title>\" --json`. The epic link comes first. One run per epic; never start a second run for the same epic.\n3. Create one task per ticket: `orca orchestration task-create --run <run> --task-title \"#<n> <ticket title>\" --deps '<json array of the task ids it waits on>' --spec-file - --json`. The title starts with `#<n>`, the ticket number. The spec's first line is the planned profile, `profile: <agent> \xB7 <model> \xB7 <effort>`, then the ticket link and what the lane must do.\n4. Pick the profile from the tier table below. Start at most the owner's lane cap of lanes at once (3 unless the owner says otherwise).\n\n| Ticket | Profile |\n|---|---|\n| Mechanical: a rename, a copy change, a config value | `claude \xB7 haiku \xB7 low` |\n| Ordinary: a feature or fix with a clear spec | `claude \xB7 sonnet \xB7 medium` |\n| Hard: design choices left open, many files, a spike | `claude \xB7 opus \xB7 high` |\n\n## Lanes\n\n5. Start each lane when its deps are merged: `orca orchestration worker-start --run <run> --task <task> --agent <agent> --model <model> --effort <effort> --worktree new-top-level --json`, with the profile from its spec line.\n6. Tell every lane to:\n   - work only on its ticket, in its own worktree and branch;\n   - open one PR whose body contains `Closes #<n>` for its ticket and for each of its subtasks it finished, and link it in Orca with `orca worktree set --worktree current --issue <n> --pr <pr number> --json`;\n   - ask with `orca orchestration ask --question \"<question>\" --json` only for a real unknown it cannot settle from the ticket, the code or the repo's rules, then end its turn and wait for the answer;\n   - mark its task done with `orca orchestration task-update` when its PR is merge-ready or merged, or failed with the reason when it cannot finish.\n7. Answer a lane's question yourself when the ticket or the repo settles it. Otherwise leave it for the owner, who answers from the panel.\n\n## Retry and stuck\n\n8. A lane that fails gets one retry, one tier higher: `orca orchestration worker-start --task <task> --retry-of <dispatch id> --agent <agent> --model <model> --effort <effort> --json`. A second failure ends the ticket as failed; do not retry again.\n9. A lane with no activity for 30 minutes is stuck. Read it with `orca orchestration worker-read`; if it waits on something the owner must do, ask the owner, otherwise stop it and retry it as a failure.\n\n## Review and merge\n\n10. Every PR gets a fresh reviewer, a new agent that did not write it. The reviewer posts one PR comment whose first line is `Reviewer: <reviewing|changes requested|approved> \xB7 <N> findings`, and a new comment in that form for every round. The lane fixes the findings and asks for the next round.\n11. A PR is merge-ready when the reviewer approved it and its checks pass. Merge it the way the repo's own rules say (its AGENTS.md, CONTRIBUTING.md or the owner's notes). When they do not allow you to merge, stop at merge-ready and tell the owner which PRs are ready.\n12. The epic is done when every ticket is merged. Close the epic issue only then.\n";
var SKILL_MD = "---\nname: run-epic\ndescription: Runs one epic as its orchestrator under the Session Activity contract, so the panel can follow every ticket. Use when asked to \"run epic <id or link>\" or to orchestrate a GitHub epic's sub-issues with Orca lanes.\n---\n\n# Epic contract\n\nYou are the orchestrator of one epic. The Session Activity panel reads Orca and the task manager to show the owner where every ticket stands, so follow these rules exactly: the panel only sees what they produce.\n\n## Run and tasks\n\n1. Read the epic and its sub-issues. Each sub-issue is one ticket. Read each ticket's \"Blocked by\" links. A ticket's own sub-issues (subtasks in Jira) are its subtasks: they are part of its one task and lane, never tasks of their own.\n2. Create one run for the epic: `orca orchestration run-create --objective \"<epic link> <epic title>\" --json`. The epic link comes first. One run per epic; never start a second run for the same epic.\n3. Create one task per ticket: `orca orchestration task-create --run <run> --task-title \"#<n> <ticket title>\" --deps '<json array of the task ids it waits on>' --spec-file - --json`. The title starts with `#<n>`, the ticket number. The spec's first line is the planned profile, `profile: <agent> \xB7 <model> \xB7 <effort>`, then the ticket link and what the lane must do.\n4. Pick the profile from the tier table below. Start at most the owner's lane cap of lanes at once (3 unless the owner says otherwise).\n\n| Ticket | Profile |\n|---|---|\n| Mechanical: a rename, a copy change, a config value | `claude \xB7 haiku \xB7 low` |\n| Ordinary: a feature or fix with a clear spec | `claude \xB7 sonnet \xB7 medium` |\n| Hard: design choices left open, many files, a spike | `claude \xB7 opus \xB7 high` |\n\n## Lanes\n\n5. Start each lane when its deps are merged: `orca orchestration worker-start --run <run> --task <task> --agent <agent> --model <model> --effort <effort> --worktree new-top-level --json`, with the profile from its spec line.\n6. Tell every lane to:\n   - work only on its ticket, in its own worktree and branch;\n   - open one PR whose body contains `Closes #<n>` for its ticket and for each of its subtasks it finished, and link it in Orca with `orca worktree set --worktree current --issue <n> --pr <pr number> --json`;\n   - ask with `orca orchestration ask --question \"<question>\" --json` only for a real unknown it cannot settle from the ticket, the code or the repo's rules, then end its turn and wait for the answer;\n   - mark its task done with `orca orchestration task-update` when its PR is merge-ready or merged, or failed with the reason when it cannot finish.\n7. Answer a lane's question yourself when the ticket or the repo settles it. Otherwise leave it for the owner, who answers from the panel.\n\n## Retry and stuck\n\n8. A lane that fails gets one retry, one tier higher: `orca orchestration worker-start --task <task> --retry-of <dispatch id> --agent <agent> --model <model> --effort <effort> --json`. A second failure ends the ticket as failed; do not retry again.\n9. A lane with no activity for 30 minutes is stuck. Read it with `orca orchestration worker-read`; if it waits on something the owner must do, ask the owner, otherwise stop it and retry it as a failure.\n\n## Review and merge\n\n10. Every PR gets a fresh reviewer, a new agent that did not write it. The reviewer posts one PR comment whose first line is `Reviewer: <reviewing|changes requested|approved> \xB7 <N> findings`, and a new comment in that form for every round. The lane fixes the findings and asks for the next round.\n11. A PR is merge-ready when the reviewer approved it and its checks pass. Merge it the way the repo's own rules say (its AGENTS.md, CONTRIBUTING.md or the owner's notes). When they do not allow you to merge, stop at merge-ready and tell the owner which PRs are ready.\n12. The epic is done when every ticket is merged. Close the epic issue only then.\n";

// src/worker/github.ts
var EPIC_QUERY = `query($owner: String!, $repo: String!, $n: Int!) {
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
}`;
var PR_FIELDS = `number url state isDraft createdAt headRefName reviewDecision
              reviews(last: 20) { nodes { body submittedAt } }
              comments(last: 20) { nodes { body createdAt } }
              commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
                __typename ... on CheckRun { status conclusion } ... on StatusContext { state }
              } } } } } }`;
var ISSUE_QUERY = `query($owner: String!, $repo: String!, $n: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $n) {
      number title url state stateReason subIssuesSummary { total }
      closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { ${PR_FIELDS} } }
    }
  }
}`;
var OPEN_EPICS_QUERY = `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    issues(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { number title url subIssuesSummary { total } }
    }
  }
}`;
var ISSUE_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/;
var ISSUE_ID = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;
var PROJECT_ID = /^github:([\w.-]+\/[\w.-]+)$/;
var parseGitHubIssue = (s) => {
  const m = ISSUE_URL.exec(s.trim()) ?? ISSUE_ID.exec(s.trim());
  if (!m) return null;
  const [, owner, repo, n] = m;
  return { owner, repo, n: Number(n), id: `${owner}/${repo}#${n}`.toLowerCase(), url: `https://github.com/${owner}/${repo}/issues/${n}` };
};
var VERDICT = /^Reviewer: (reviewing|changes requested|approved)(?: · (\d+) findings?)?/m;
var canceled = (i) => i.state === "CLOSED" && (i.stateReason === "NOT_PLANNED" || i.stateReason === "DUPLICATE");
var FAILED = /* @__PURE__ */ new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
function checksOf(contexts) {
  const done = contexts.filter((c) => c.__typename === "CheckRun" ? c.status === "COMPLETED" : c.state !== "PENDING" && c.state !== "EXPECTED");
  const failing = done.filter((c) => FAILED.has((c.__typename === "CheckRun" ? c.conclusion : c.state) ?? "")).length;
  return { done: done.length, total: contexts.length, failing, running: done.length < contexts.length };
}
function verdictOf(pr) {
  const posts = [
    ...pr.reviews.nodes.map((r) => ({ body: r.body, at: r.submittedAt })),
    ...pr.comments.nodes.map((c) => ({ body: c.body, at: c.createdAt }))
  ].filter((p) => !!p.at).sort((a, b) => b.at.localeCompare(a.at));
  for (const p of posts) {
    const m = VERDICT.exec(p.body ?? "");
    if (m) return { state: m[1], findings: m[2] ? Number(m[2]) : null };
  }
  return null;
}
var REVIEW = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", REVIEW_REQUIRED: "Review required" };
function toPr(pr) {
  const contexts = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [];
  return {
    number: pr.number,
    url: pr.url,
    state: pr.state === "MERGED" ? "Merged" : pr.state === "CLOSED" ? "Closed" : pr.isDraft ? "Draft" : "Open",
    checks: checksOf(contexts),
    review: pr.reviewDecision ? REVIEW[pr.reviewDecision] : null,
    createdAt: pr.createdAt,
    branch: pr.headRefName,
    verdict: verdictOf(pr)
  };
}
function parseEpic(res) {
  if (res.errors?.length) throw new Error(res.errors[0].message);
  const issue = res.data?.repository?.issue;
  if (!issue) throw new Error("Issue not found");
  const idOf = (url) => parseGitHubIssue(url)?.id ?? url;
  return {
    id: idOf(issue.url),
    title: issue.title,
    url: issue.url,
    kind: "github",
    tickets: issue.subIssues.nodes.map((t) => ({
      id: idOf(t.url),
      number: t.number,
      title: t.title,
      url: t.url,
      open: t.state === "OPEN",
      canceled: canceled(t),
      blockers: t.blockedBy.nodes.filter((b) => b.state === "OPEN").map((b) => idOf(b.url)),
      prs: t.closedByPullRequestsReferences.nodes.map(toPr).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      ...t.subIssues?.nodes.length ? { subtasks: t.subIssues.nodes.map((s) => ({ id: idOf(s.url), number: s.number, title: s.title, url: s.url, open: s.state === "OPEN", canceled: canceled(s) })) } : {}
    }))
  };
}
function parseIssue(res) {
  if (res.errors?.length) throw new Error(res.errors[0].message);
  const issue = res.data?.repository?.issue;
  if (!issue) throw new Error("Issue not found");
  return {
    id: parseGitHubIssue(issue.url)?.id ?? issue.url,
    number: issue.number,
    title: issue.title,
    url: issue.url,
    open: issue.state === "OPEN",
    canceled: canceled(issue),
    epic: (issue.subIssuesSummary?.total ?? 0) > 0,
    prs: issue.closedByPullRequestsReferences.nodes.map(toPr).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  };
}
function gitHub(cli2) {
  const repoOf = async (cwd) => (await cli2("gh", ["repo", "view", "--json", "nameWithOwner"], { cwd })).nameWithOwner;
  return {
    kind: "github",
    parse: (s) => {
      const p = parseGitHubIssue(s);
      return p && { id: p.id, url: p.url };
    },
    async epic(id) {
      const p = parseGitHubIssue(id);
      if (!p) throw new Error(`Not a GitHub issue: ${id}`);
      const args = ["api", "graphql", "-f", `query=${EPIC_QUERY}`, "-f", `owner=${p.owner}`, "-f", `repo=${p.repo}`, "-F", `n=${p.n}`];
      return parseEpic(await cli2("gh", args));
    },
    repoOf,
    repoOfProject: (projectId) => PROJECT_ID.exec(projectId)?.[1] ?? null,
    async openEpics(nameWithOwner) {
      return (await openOf(nameWithOwner)).filter((i) => i.subIssuesSummary.total > 0).map((i) => ({ id: `${nameWithOwner}#${i.number}`.toLowerCase(), title: i.title, ticketCount: i.subIssuesSummary.total }));
    },
    async issue(id) {
      const p = parseGitHubIssue(id);
      if (!p) throw new Error(`Not a GitHub issue: ${id}`);
      const args = ["api", "graphql", "-f", `query=${ISSUE_QUERY}`, "-f", `owner=${p.owner}`, "-f", `repo=${p.repo}`, "-F", `n=${p.n}`];
      return parseIssue(await cli2("gh", args));
    },
    async openIssues(nameWithOwner) {
      return (await openOf(nameWithOwner)).filter((i) => i.subIssuesSummary.total === 0).map((i) => ({ id: `${nameWithOwner}#${i.number}`.toLowerCase(), title: i.title }));
    }
  };
  async function openOf(nameWithOwner) {
    const [owner, repo] = nameWithOwner.split("/");
    const res = await cli2("gh", ["api", "graphql", "-f", `query=${OPEN_EPICS_QUERY}`, "-f", `owner=${owner}`, "-f", `repo=${repo}`]);
    if (res.errors?.length) throw new Error(res.errors[0].message);
    return res.data?.repository.issues.nodes ?? [];
  }
}
var HEAD_LIMIT = "200";
var PR_BATCH = 25;
async function listPrHeads(cli2, repo) {
  const list = await cli2("gh", ["pr", "list", "--repo", repo, "--state", "all", "--limit", HEAD_LIMIT, "--json", "number,title,headRefName,createdAt"]);
  return list.map((p) => ({ number: p.number, title: p.title, branch: p.headRefName, createdAt: p.createdAt }));
}
var prsQuery = (numbers) => `query PullRequests($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
${numbers.map((n) => `    p${n}: pullRequest(number: ${n}) { ${PR_FIELDS} }`).join("\n")}
  }
}`;
async function readPrs(cli2, repo, heads) {
  const [owner, name] = repo.split("/");
  const batches = Array.from({ length: Math.ceil(heads.length / PR_BATCH) }, (_, i) => heads.slice(i * PR_BATCH, (i + 1) * PR_BATCH));
  const read = await Promise.all(
    batches.map(async (batch) => {
      const res = await cli2("gh", ["api", "graphql", "-f", `query=${prsQuery(batch.map((h) => h.number))}`, "-f", `owner=${owner}`, "-f", `repo=${name}`]);
      if (res.errors?.length) throw new Error(res.errors[0].message);
      return batch.flatMap((h) => {
        const pr = res.data?.repository?.[`p${h.number}`];
        return pr ? [{ ...toPr(pr), title: h.title }] : [];
      });
    })
  );
  return read.flat();
}

// src/model/label.ts
var labelOf = (id) => {
  const i = id.lastIndexOf("#");
  return i < 0 ? id : id.slice(i);
};

// src/model/run-order.ts
var shortName = (r) => {
  if (r.kind === "issue") return `#${r.number}`;
  const words = r.title.trim().split(/\s+/);
  return words.length > 3 ? `${words.slice(0, 3).join(" ")}\u2026` : r.title.trim();
};
var ATTENTION = {
  "Needs you": 0,
  Failed: 1,
  Stuck: 2,
  Stopped: 3,
  "Merge-ready": 4,
  Running: 5,
  "PR open": 5,
  "In review": 5,
  Merged: 6,
  Done: 6,
  Canceled: 6
};

// src/worker/runs.ts
var ISSUE_PREFIX = "Issue: ";
var TASK_PREFIX = "Task: ";
function runOfObjective(objective, runId, parse) {
  const o = objective.trim();
  if (o.startsWith(ISSUE_PREFIX)) {
    const [link = "", ...rest] = o.slice(ISSUE_PREFIX.length).trim().split(/\s+/);
    return { kind: "issue", id: parse(link)?.id ?? null, title: rest.join(" ") };
  }
  if (o.startsWith(TASK_PREFIX)) return { kind: "task", id: `task:${runId}`, title: o.slice(TASK_PREFIX.length).trim() };
  return null;
}
var inOrder = (tasks) => [...tasks].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
function stepsOf(given) {
  const tasks = inOrder(given);
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const done = new Set(tasks.filter((t) => t.status === "completed").map((t) => t.id));
  return tasks.map((t) => {
    const state = STEP_STATE[t.status] ?? "To do";
    return {
      id: t.id,
      title: t.title,
      state,
      startedAt: null,
      waitsFor: (t.deps ?? []).filter((d) => !done.has(d)).map((d) => titles.get(d) ?? d),
      error: state === "Failed" ? t.result || "Failed" : null
    };
  });
}
function runState({ open, canceled: canceled2, prs, steps, kind, hasRun, live, needsYou: needsYou2, idleMs }) {
  if (needsYou2) return "Needs you";
  if (!live && steps.some((s) => s.state === "Failed")) return "Failed";
  const pr = prs.find((p) => p.state !== "Closed");
  if (pr?.state === "Merged") return "Merged";
  if (!open) return canceled2 && !prs.some((p) => p.state === "Merged") ? "Canceled" : "Done";
  if (live && idleMs !== null && idleMs > STUCK_MS) return "Stuck";
  const gone = hasRun && !live;
  const left = !steps.length || steps.some((s) => s.state !== "Done");
  if (gone && left) return "Stopped";
  if (gone && !pr && kind === "task") return "Done";
  if (pr?.state === "Open") return reviewState(pr);
  if (pr) return "PR open";
  return gone ? "Stopped" : "Running";
}
function laneFor(run2, task, sessions, now) {
  const at = (dispatchId) => run2.dispatches[dispatchId]?.dispatchedAt ?? "";
  const tries = run2.workers.filter((w) => w.taskId === task.id).sort((a, b) => at(a.dispatchId).localeCompare(at(b.dispatchId)));
  const worker = tries.find((w) => w.dispatchId === task.dispatchId) ?? tries.at(-1);
  const dispatch = run2.dispatches[worker.dispatchId];
  const question = questionOf(run2, worker);
  const lastOut = lastActivity(run2, worker);
  const state = task.status === "completed" ? "Merge-ready" : laneState({ ticket: { open: true, prs: [], blockers: [] }, task, tries: tries.filter(isTry).length, live: worker.live, needsYou: !!question, idleMs: lastOut === null ? null : now - lastOut });
  return {
    id: task.id,
    title: task.title,
    state,
    profile: dispatch?.profile ?? null,
    prs: [],
    lastActivityAt: lastOut ? new Date(lastOut).toISOString() : null,
    hasSession: !!worker.terminal && worker.terminal in run2.terminals || !!dispatch?.paneKey && sessions.has(dispatch.paneKey),
    holdsLane: worker.live,
    question
  };
}
function buildRun({ id, kind, title, issue, run: run2, stored, sessions, now, lastReadAt, readError }) {
  const handle = run2?.run.coordinator ?? null;
  const live = !!run2 && !!handle && handle in run2.terminals;
  const pane = handle ? run2?.panes?.[handle] : void 0;
  const agent = pane?.paneKey ? run2?.agents?.[pane.paneKey] : void 0;
  const tasks = inOrder(run2?.tasks ?? []);
  const steps = stepsOf(tasks);
  const lanes = run2 ? tasks.filter((t) => run2.workers.some((w) => w.taskId === t.id)).map((t) => laneFor(run2, t, sessions, now)) : [];
  const waiting = live && (agent?.state === "waiting" || agent?.state === "blocked");
  const question = waiting ? { text: agent.message?.trim() || "The session is waiting for you.", askedAt: new Date(agent.updatedAt ?? Date.parse(run2.run.createdAt)).toISOString(), replySupported: false } : lanes.find((l) => l.question)?.question ?? null;
  const lastOut = handle && run2?.terminals[handle] || null;
  const trackerPrs = issue?.prs ?? [];
  const state = runState({ open: issue?.open ?? true, canceled: issue?.canceled, prs: trackerPrs, steps, kind, hasRun: !!run2, live, needsYou: !!question, idleMs: lastOut === null ? null : now - lastOut });
  const failed = steps.find((s) => s.state === "Failed");
  const folder = pane?.path?.split("/").filter(Boolean).at(-1);
  return {
    id,
    kind,
    number: issue?.number ?? (kind === "issue" ? Number(id.slice(id.lastIndexOf("#") + 1)) : null),
    title: issue?.title || title || id,
    url: issue?.url ?? null,
    state,
    steps,
    prs: trackerPrs.map(({ number, url, state: state2, checks, review }) => ({ number, url, state: state2, checks, review })),
    question,
    lanes,
    // shortcut: Orca's terminal names the agent only, not its model or effort; add them when the run records the session's launch.
    profile: pane ? { agent: pane.agent ?? "claude", model: null, effort: null } : null,
    workspace: folder ? [folder, pane?.branch].filter(Boolean).join(" \xB7 ") : null,
    startedAt: stored?.startedAt ?? run2?.run.createdAt ?? null,
    startedBy: stored?.startedBy ?? (run2 ? "prompt" : null),
    lastActivityAt: lastOut ? new Date(lastOut).toISOString() : null,
    lastReadAt,
    readError,
    hasSession: live || !!pane?.paneKey && sessions.has(pane.paneKey),
    error: state === "Failed" && failed ? `${failed.title} failed: ${failed.error}` : null
  };
}
function diffRuns(prev, runs, at) {
  const events = [];
  const next = {};
  for (const r of runs) {
    const before = prev[r.id];
    const add = (type, extra = {}) => events.push({ type, runId: r.id, at, ...extra });
    next[r.id] = {
      state: r.state,
      lanes: r.lanes.length,
      steps: Object.fromEntries(
        r.steps.map((s) => {
          const was = before?.steps[s.id];
          return [s.id, { state: s.state, since: was?.state === s.state ? was.since : before ? at : null }];
        })
      )
    };
    if (!before) continue;
    for (const s of r.steps) {
      if (s.state === before.steps[s.id]?.state) continue;
      if (s.state === "Doing") add("Step started", { step: s.title });
      if (s.state === "Done") add("Step done", { step: s.title });
    }
    if (r.lanes.length >= 2 && r.lanes.length > before.lanes) add("Split into lanes", { lanes: r.lanes.length });
    if (r.state !== before.state) {
      if (r.state === "Needs you" || r.state === "Failed" || r.state === "Stopped" || r.state === "Canceled") add(r.state);
      const merged = r.prs.find((p) => p.state === "Merged");
      if (r.state === "Merged" || r.state === "Done") add("Done", merged ? { pr: { number: merged.number, url: merged.url } } : {});
    }
  }
  for (const id of Object.keys(prev)) if (!next[id]) next[id] = prev[id];
  return { events: events.reverse(), next };
}
var withStepStarts = (r, snap2) => ({
  ...r,
  steps: r.steps.map((s) => s.state === "Doing" ? { ...s, startedAt: snap2?.steps[s.id]?.since ?? null } : s)
});
var quoted = (s) => s.replace(/\s+/g, " ").trim().replace(/["\\`$]/g, "\\$&");
var STEPS_LINE = 'Track your steps as tasks in this Orca run: create one task per step with `orca orchestration task-create --run <run> --task-title "<step>" --spec "<what it covers>"`, set it `dispatched` when you start it and `completed` or `failed` when it ends.';
var ASK_STEPS = [
  "Keep a to-do list for this work in Orca, so that the Session Activity panel shows it.",
  `Create this session's Orca run once: \`orca orchestration run-create --objective "${TASK_PREFIX}<this work in a few words>" --json\`.`,
  STEPS_LINE,
  "Then go on with your work."
].join("\n\n");
function runPromptFor(work, notes) {
  const objective = work.kind === "issue" ? `${ISSUE_PREFIX}${work.url} ${work.title}` : `${TASK_PREFIX}${work.text}`;
  return [
    work.kind === "issue" ? `Work on issue ${work.url}: ${work.title}. Open one PR for it.` : `Task: ${work.text.trim()}`,
    `First create this session's Orca run: \`orca orchestration run-create --objective "${quoted(objective)}" --json\`.`,
    STEPS_LINE,
    work.kind === "issue" && `Link the PR with \`orca worktree set --worktree current --issue ${work.number} --pr <pr> --json\`.`,
    notes?.trim() && `Notes:
${notes.trim()}`
  ].filter(Boolean).join("\n\n");
}

// src/worker/notifications.ts
var hash = (e) => labelOf(e.id);
var cut = (s, n) => s.length > n ? `${s.slice(0, n - 1)}\u2026` : s;
function runNotice(r) {
  const name = shortName(r);
  if (r.state === "Needs you" || r.state === "Stuck") return { key: `${r.id}|needs|${r.question?.askedAt ?? ""}`, title: `${name} needs you`, body: r.question?.text };
  if (r.state === "Failed") return { key: `${r.id}|failed`, title: `${name} failed`, body: r.error ?? void 0 };
  if (r.state === "Stopped") {
    const left = r.steps.filter((s) => s.state !== "Done").length;
    return { key: `${r.id}|stopped`, title: `${name} stopped`, body: left ? `The session ended with ${left} step${left === 1 ? "" : "s"} left.` : "The session ended." };
  }
  if (r.state === "Merged" || r.state === "Done") {
    const pr = r.prs.find((p) => p.state === "Merged");
    return { key: `${r.id}|done`, title: `${name} is done`, body: pr ? `PR #${pr.number} is merged.` : r.steps.length ? `All ${r.steps.length} steps are done.` : void 0 };
  }
  return null;
}
function noticesFor(epics, runs = []) {
  return [...epicNotices(epics), ...runs.flatMap((r) => runNotice(r) ?? [])];
}
function epicNotices(epics) {
  return epics.flatMap((e) => {
    const lanes = e.tickets.flatMap((t) => {
      if (t.state === "Needs you" || t.state === "Stuck")
        return [{ key: `${e.id}|needs|${t.id}|${t.question?.askedAt ?? ""}`, title: `${labelOf(t.id)} needs you \xB7 Epic ${hash(e)}`, body: t.question?.text }];
      if (t.state === "Failed") return [{ key: `${e.id}|failed|${t.id}`, title: `${labelOf(t.id)} failed \xB7 Epic ${hash(e)}`, body: t.error ?? void 0 }];
      return [];
    });
    const done = e.end === "done" ? [{ key: `${e.id}|done`, title: `Epic ${hash(e)} is done`, body: `All ${e.counts.total} tickets are merged.` }] : [];
    return [...lanes, ...done];
  });
}
function notifier(orca2) {
  let seen;
  const run2 = async (epics, runs) => {
    try {
      seen ??= await orca2.storage.get("notified") ?? [];
      const unread = new Set([...epics.filter((e) => e.readError || !e.tickets.length || e.tickets.some((t) => t.state === "Unknown")), ...runs.filter((r) => r.readError)].map((e) => e.id));
      const notices = noticesFor(
        epics.filter((e) => !unread.has(e.id)),
        runs.filter((r) => !unread.has(r.id))
      );
      const kept = seen.filter((k) => unread.has(k.split("|")[0]));
      const shown = [];
      for (const n of notices) {
        if (!seen.includes(n.key)) {
          try {
            const { delivered } = await orca2.host.call("notifications.show", { title: cut(n.title, 120), ...n.body && { body: cut(n.body, 1e3) } });
            if (delivered === false) continue;
          } catch (e) {
            orca2.log(`notifications: ${e instanceof Error ? e.message : String(e)}`);
            continue;
          }
        }
        shown.push(n.key);
      }
      const next = [...kept, ...shown];
      if (JSON.stringify(next) !== JSON.stringify(seen)) {
        seen = next;
        await orca2.storage.set("notified", next);
      }
    } catch (e) {
      orca2.log(`notifications: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  let chain = Promise.resolve();
  return (epics, runs = []) => chain = chain.then(() => run2(epics, runs));
}

// src/worker/status-bar.ts
var sum = (epics, f) => epics.reduce((n, e) => n + f(e), 0);
var needsYou = (e) => e.counts.needsYou + e.counts.stuck;
function tooltipLine(e, several) {
  const needs = needsYou(e);
  const named2 = several && needs === 1 ? e.tickets.find((t) => t.state === "Needs you" || t.state === "Stuck") : void 0;
  const parts = [
    `${e.counts.activeLanes} of ${e.counts.cap} lanes active`,
    needs && (named2 ? `${labelOf(named2.id)} needs you` : `${needs} needs you`),
    e.counts.failed && `${e.counts.failed} failed`
  ];
  return `Epic ${hash(e)}: ${parts.filter(Boolean).join(", ")}`;
}
function tooltipFor(lines) {
  const fit = (n2) => [...lines.slice(0, n2), ...n2 < lines.length ? [`+${lines.length - n2} more`] : []].join("\n");
  let n = lines.length;
  while (n > 0 && fit(n).length > 256) n--;
  return fit(n);
}
var isDone = (r) => r.state === "Merged" || r.state === "Done";
var runNeeds = (r) => r.state === "Needs you" || r.state === "Stuck";
var stepsDone = (r) => `${r.steps.filter((s) => s.state === "Done").length}/${r.steps.length} steps`;
var WORD = {
  "Needs you": ["warning", "needs you"],
  Stuck: ["warning", "needs you"],
  Failed: ["danger", "failed"],
  Stopped: ["warning", "stopped"],
  "Merge-ready": ["success", "ready to merge"],
  Merged: ["success", "done"],
  Done: ["success", "done"],
  "PR open": ["accent", "PR open"],
  "In review": ["accent", "in review"],
  Running: ["accent", "running"]
};
function runStatus(r) {
  const [tone, word] = WORD[r.state];
  return tone === "accent" && r.steps.length ? [tone, stepsDone(r)] : [tone, word];
}
function runLine(r) {
  const name = r.kind === "issue" ? `Issue ${shortName(r)}` : shortName(r);
  return `${name}: ${[r.state !== "Running" && WORD[r.state][1], r.steps.length && !isDone(r) && stepsDone(r)].filter(Boolean).join(", ") || "running"}`;
}
function epicLine(e) {
  const attention = [needsYou(e) && `${needsYou(e)} needs you`, e.counts.failed && `${e.counts.failed} failed`].filter(Boolean).join(", ");
  return `Epic ${hash(e)}: ${[attention, `${e.counts.merged} of ${e.counts.total} merged`].filter(Boolean).join(" \xB7 ")}`;
}
var epicRank = (e) => e.counts.failed ? ATTENTION.Failed : needsYou(e) ? ATTENTION["Needs you"] : e.end === "done" ? ATTENTION.Done : ATTENTION.Running;
function withRuns(epics, runs) {
  const lines = [...epics.map((e) => ({ rank: epicRank(e), line: epicLine(e) })), ...runs.map((r) => ({ rank: ATTENTION[r.state], line: runLine(r) }))].sort((a, b) => a.rank - b.rank).map((l) => l.line);
  if (!epics.length && runs.length === 1) {
    const [tone2, words] = runStatus(runs[0]);
    return { visible: true, text: `${shortName(runs[0])} \xB7 ${words}`, tone: tone2, tooltip: tooltipFor(lines) };
  }
  const needs = sum(epics, needsYou) + runs.filter(runNeeds).length;
  const failed = sum(epics, (e) => e.counts.failed) + runs.filter((r) => r.state === "Failed").length;
  const allDone = epics.every((e) => e.end === "done") && runs.every(isDone);
  const tone = failed ? "danger" : needs ? "warning" : allDone ? "success" : "accent";
  const text = [`${epics.length + runs.length} runs`, needs && `${needs} needs you`, failed && `${failed} failed`].filter(Boolean).join(" \xB7 ");
  return { visible: true, text, tone, tooltip: tooltipFor(lines) };
}
function statusBarFor(epics, all = []) {
  const runs = all.filter((r) => r.state !== "Canceled");
  if (runs.length) return withRuns(epics, runs);
  if (!epics.length) return { visible: false };
  const several = epics.length > 1;
  const failed = sum(epics, (e) => e.counts.failed);
  const needs = sum(epics, needsYou);
  const merged = sum(epics, (e) => e.counts.merged);
  const total = sum(epics, (e) => e.counts.total);
  const progress = merged === total && total > 0 ? `all ${total} merged` : `${merged} of ${total} merged`;
  const [tone, state] = failed ? ["danger", `${failed} failed`] : needs ? ["warning", several ? `${needs} needs you` : `${needs} needs you \xB7 ${progress}`] : [merged === total && total > 0 ? "success" : "accent", progress];
  return {
    visible: true,
    text: `${several ? `${epics.length} epics` : hash(epics[0])} \xB7 ${state}`,
    tone,
    tooltip: tooltipFor(epics.map((e) => tooltipLine(e, several)))
  };
}
function statusBar(orca2) {
  return async (epics, runs = []) => {
    const item = statusBarFor(epics, runs);
    try {
      await orca2.host.call("statusBar.update", { id: "session-activity", icon: "layers", ...item });
    } catch (e) {
      orca2.log(`statusBar: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
}

// src/worker/app.ts
var POLL_MS = 3e4;
var GITHUB_MS = 3e4;
var MAX_POLL_MS = 48e4;
var READ_MS = 15e3;
var LINK_MS = 15e3;
var JIRA_MS = 4e4;
var BACKOFF_MS = 6e4;
var MAX_BACKOFF_MS = 3e5;
var SOFT_MS = 5e3;
var UNREACHABLE = /timed out|could not connect/i;
var CANNOT_CONNECT = /could not connect/i;
var SWEEP_MS = 5 * 6e4;
var LINK_RECHECK_MS = 5 * 6e4;
var PROBE_MS2 = 5e3;
var SLOW_TICK_MS = 5e3;
var DEFAULT_CAP = 3;
var MAX_SESSIONS = 100;
var START_GRACE_MS = 10 * 6e4;
var nextDelay = (current, rateLimited) => rateLimited ? Math.min(current * 2, MAX_POLL_MS) : GITHUB_MS;
var nextBackoff = (error, current) => UNREACHABLE.test(error) ? current ? Math.min(current * 2, MAX_BACKOFF_MS) : BACKOFF_MS : null;
var promptFor = (url, { skill: skill2, cap, notes }) => [skill2 && `Load skill ${skill2} first.`, CONTRACT.trim(), `Epic: ${url}`, `Lane cap: ${cap}`, notes?.trim() && `Notes:
${notes.trim()}`].filter(Boolean).join("\n\n");
var message = (e) => e instanceof Error ? e.message : String(e);
var delay = (ms) => new Promise((r) => setTimeout(r, ms).unref?.());
var settles = (p, ms) => Promise.race([p.then(() => true, () => true), delay(ms).then(() => false)]);
var newReads = () => ({ jira: /* @__PURE__ */ new Map(), heads: /* @__PURE__ */ new Map(), prs: /* @__PURE__ */ new Map() });
function shared(m, key, read) {
  let p = m.get(key);
  if (!p) {
    p = read();
    p.catch(() => {
    });
    m.set(key, p);
  }
  return p;
}
function start(orca2, { cli: cli2, now, tm = gitHub(cli2), isHere = existsSync2, slowTickMs = SLOW_TICK_MS, softMs = SOFT_MS }) {
  const iso2 = () => new Date(now()).toISOString();
  let stored = {};
  let storedRuns = {};
  let pendingTasks = [];
  let activity = [];
  let snapshot = {};
  let runSnapshot = {};
  let sessions = {};
  const runs = /* @__PURE__ */ new Map();
  const todos = /* @__PURE__ */ new Map();
  const issues = /* @__PURE__ */ new Map();
  const orcaErrors = /* @__PURE__ */ new Map();
  const trackers = /* @__PURE__ */ new Map();
  const ghErrors = /* @__PURE__ */ new Map();
  let linked = /* @__PURE__ */ new Map();
  const linkCheck = /* @__PURE__ */ new Map();
  const trees = /* @__PURE__ */ new Map();
  let homes = {};
  const spaces = /* @__PURE__ */ new Map();
  const spaceReads = /* @__PURE__ */ new Map();
  const runsRead = /* @__PURE__ */ new Set();
  const runsLate = /* @__PURE__ */ new Set();
  const tiesRead = /* @__PURE__ */ new Map();
  const spaceAt = /* @__PURE__ */ new Map();
  const spaceErrors = /* @__PURE__ */ new Map();
  let ticketAt = /* @__PURE__ */ new Map();
  const repoAt = /* @__PURE__ */ new Map();
  const jiraUrls = /* @__PURE__ */ new Map();
  const jiraRepos = /* @__PURE__ */ new Map();
  const linkErrors = /* @__PURE__ */ new Map();
  let ghDelay = GITHUB_MS;
  let ghNext = 0;
  const dispatchCache = /* @__PURE__ */ new Map();
  const located = /* @__PURE__ */ new Map();
  let environments = [];
  const lostUntil = /* @__PURE__ */ new Map();
  const backoff = /* @__PURE__ */ new Map();
  const down = (env) => !!env && now() < (backoff.get(env)?.until ?? 0);
  const suspect = (env) => !!env && backoff.has(env);
  const failed = (env, e, what) => {
    if (!env) return false;
    if (down(env)) return true;
    const ms = nextBackoff(message(e), backoff.get(env)?.ms);
    if (!ms) return false;
    backoff.set(env, { until: now() + ms, ms });
    orca2.log(`${what} (${env}): ${message(e)}; skipped for ${ms / 1e3} s`);
    return true;
  };
  let budgetEnd = 0;
  const budget = () => Math.max(0, budgetEnd - Date.now());
  const pendingRuns = /* @__PURE__ */ new Map();
  const pendingLinks = /* @__PURE__ */ new Map();
  async function envRead(m, env, read, lost) {
    let entry = m.get(env);
    if (!entry) {
      const mine = { done: false };
      entry = mine;
      m.set(env, mine);
      const settled = read().then(
        (value) => (mine.done = true, mine.result = { status: "fulfilled", value }),
        (reason) => (mine.done = true, mine.result = { status: "rejected", reason })
      );
      const wait = suspect(env) ? 0 : budget();
      if (wait) await settles(settled, wait);
      if (!mine.done)
        void settled.then((r) => {
          if (m.get(env) !== mine) return;
          if (r.status === "fulfilled") return void (!stopped && refresh());
          m.delete(env);
          lost(r.reason);
        });
    }
    if (!entry.done) return void 0;
    m.delete(env);
    return entry.result;
  }
  const dropDone = (m, env) => {
    if (env && m.get(env)?.done) m.delete(env);
  };
  const checking = /* @__PURE__ */ new Map();
  const repoReads = /* @__PURE__ */ new Map();
  async function repoRead(env, key, path) {
    let asked2 = repoReads.get(key);
    const out = !!asked2;
    if (!asked2) {
      asked2 = viaEnv(env, tmFor(env).repoOf(path)).then((repo) => (repo && repoAt.set(key, repo), repo), () => null).finally(() => repoReads.delete(key));
      repoReads.set(key, asked2);
    }
    if (!env || await settles(asked2, out ? 0 : budget())) return asked2;
    void asked2.then((repo) => void (repo && !stopped && refresh()));
    return null;
  }
  const trackerReads = /* @__PURE__ */ new Map();
  let focusEnv = null;
  const discovered = /* @__PURE__ */ new Set();
  const linking = /* @__PURE__ */ new Set();
  const mayBeEpic = (id) => {
    const c = linkCheck.get(id);
    return !c || c.epic || !!c.error;
  };
  const linkIds = (l, repo) => [
    ...l.jira.map((j) => j.key),
    ...repo ? l.issues.map((n) => tm.parse(`${repo}#${n}`)?.id).filter((id) => !!id) : []
  ];
  let sweepNext = 0;
  const tracked = () => {
    const held = /* @__PURE__ */ new Set([focusEnv, ...discovered, ...linking, ...linked.values(), ...[...runs.values()].map((s) => s.environment)]);
    for (const v of [...Object.values(stored), ...Object.values(storedRuns)]) held.add(v.environment);
    return environments.filter((e) => held.has(e));
  };
  const lineage = /* @__PURE__ */ new Map();
  const cliFor = (environment) => environment ? (tool, args, options) => tool === "orca" ? cli2(tool, [...args, "--environment", environment], options).catch((e) => {
    if (CANNOT_CONNECT.test(message(e))) failed(environment, e, `orca ${args.slice(0, 2).join(" ")}`);
    throw e;
  }) : cli2(tool, args, { ...options, environment }) : cli2;
  const tmFor = (environment) => environment ? gitHub(cliFor(environment)) : tm;
  const viaEnv = (env, p) => env ? within(READ_MS, p) : p;
  const jiraOf = (reads, env, id) => shared(reads.jira, `${env}|${id}`, () => env ? within(JIRA_MS, jiraEpic(cliFor(env), id)) : jiraEpic(cli2, id));
  const headsOf = (reads, env, repo) => shared(reads.heads, `${env}|${repo}`, () => viaEnv(env, listPrHeads(cliFor(env), repo)));
  const prsOf = (reads, env, repo, heads) => shared(reads.prs, `${env}|${repo}|${heads.map((h) => h.number).sort((a, b) => a - b)}`, () => viaEnv(env, readPrs(cliFor(env), repo, heads)));
  const prsSeen = /* @__PURE__ */ new Map();
  let all = { epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: DEFAULT_CAP }, activity: [] };
  let model = all;
  let focus = null;
  let focusRead = false;
  let hasAll = false;
  let focusSeq = 0;
  const focusSeen = /* @__PURE__ */ new Map();
  let posted = "";
  let stopped = false;
  const showStatusBar = statusBar(orca2);
  const notify = notifier(orca2);
  let timer;
  const load = async (key, fallback) => {
    try {
      return await orca2.storage.get(key) ?? fallback;
    } catch (e) {
      orca2.log(`storage ${key}: ${message(e)}`);
      return fallback;
    }
  };
  const save = async (key, value) => {
    try {
      await orca2.storage.set(key, value);
    } catch (e) {
      orca2.log(`storage ${key}: ${message(e)}`);
    }
  };
  const setting = async (key) => {
    try {
      return await orca2.settings.get(key) ?? null;
    } catch {
      return null;
    }
  };
  const orchestratorSkill = async () => {
    const v = await setting("orchestratorSkill");
    return v === null ? "run-epic" : String(v) || null;
  };
  const laneCap = async () => Number(await setting("laneCap")) || DEFAULT_CAP;
  const loaded = (async () => {
    stored = await load("epics", stored);
    storedRuns = await load("runs", storedRuns);
    pendingTasks = await load("pendingTasks", pendingTasks);
    activity = await load("activity", activity);
    snapshot = await load("snapshot", snapshot);
    runSnapshot = await load("runSnapshot", runSnapshot);
    sessions = await load("sessions", sessions);
    environments = await load("environments", environments);
    homes = await load("homes", homes);
  })();
  const storeOf = (kind) => kind ? storedRuns : stored;
  const removedBefore = (id, state) => {
    const removed = storeOf(state.kind)[id]?.removed;
    return !!removed && state.run.createdAt <= removed;
  };
  const visibleIn = (store) => (id) => {
    const { removed, startedAt } = store()[id] ?? {};
    return !removed || !!startedAt || (runs.get(id)?.run.createdAt ?? "") > removed;
  };
  const visible = visibleIn(() => stored);
  const visibleRun = visibleIn(() => storedRuns);
  async function readOrca(envs, ok) {
    try {
      const runtimes = [null, ...envs];
      const read = await Promise.all(
        runtimes.map(async (env) => {
          if (down(env)) return dropDone(pendingRuns, env), { env, skip: true };
          if (env && sweptRuns.has(env)) pendingRuns.delete(env);
          if (!env) return readRuntime(env).then((read2) => ({ env, ...read2 }), (e) => ({ env, error: e }));
          const r = await envRead(pendingRuns, env, () => within(READ_MS, readRuntime(env)), (e) => lostRuns(env, e));
          return !r ? { env, skip: true } : r.status === "fulfilled" ? { env, ...r.value } : { env, error: r.reason };
        })
      );
      const newest = /* @__PURE__ */ new Map();
      const keep = (id, state) => {
        if (!newest.has(id) || newest.get(id).run.createdAt < state.run.createdAt) newest.set(id, state);
      };
      for (const r of read) {
        if ("states" in r) {
          for (const [id, state] of r.states) keep(id, state);
          orcaErrors.delete(r.env);
          runsRead.add(r.env);
          for (const [key, epic] of r.ties) tiesRead.set(key, epic);
          if (r.env) runsLate.delete(r.env);
          if (r.env) backoff.delete(r.env);
          ok.add(`runs|${r.env}`);
        } else {
          for (const [id, state] of runs) if ((state.environment ?? null) === r.env) keep(id, state);
          if ("error" in r) lostRuns(r.env, r.error);
          else if (r.env) runsLate.add(r.env);
        }
      }
      for (const [id, state] of runs) if (!runtimes.includes(state.environment ?? null)) keep(id, state);
      runs.clear();
      for (const [id, state] of newest) if (!removedBefore(id, state)) runs.set(id, state);
    } catch (e) {
      orcaErrors.set(null, { source: "orca", message: message(e) });
    }
  }
  const lostLinks = (env, e) => {
    if (!failed(env, e, "worktree list") && linkErrors.get(env) !== message(e)) orca2.log(`worktree list${env ? ` (${env})` : ""}: ${message(e)}`);
    linkErrors.set(env, message(e));
  };
  const lostRuns = (env, e) => {
    orcaErrors.set(env, { source: "orca", message: message(e) });
    failed(env, e, "run list");
  };
  async function readRuntime(environment) {
    const c = cliFor(environment);
    const last = [...runs.values()].filter((s) => (s.environment ?? null) === environment);
    const early = /* @__PURE__ */ new Map();
    for (const s of last) shared(early, s.run.id, () => readRun(c, s.run, {}, dispatchCache));
    const earlyAgents = last.length ? readAgents(c) : null;
    earlyAgents?.catch(() => {
    });
    const [all2, { last: terminals, panes }] = await (take(sweptRuns, environment) ?? Promise.all([readRuns(c), readTerminalList(c)]));
    const newest = /* @__PURE__ */ new Map();
    const plain = /* @__PURE__ */ new Map();
    for (const r of all2) {
      const named2 = runOfObjective(r.objective, r.id, tm.parse);
      const id = named2 ? named2.id : idOf(r) ?? lineage.get(`${environment}|${r.id}`)?.epic;
      if (id && (!newest.has(id) || newest.get(id).run.createdAt < r.createdAt)) newest.set(id, { run: r, kind: named2?.kind });
      if (!named2 && !id && r.coordinator && r.coordinator in terminals && (plain.get(r.coordinator)?.createdAt ?? "") < r.createdAt) plain.set(r.coordinator, r);
    }
    const ties = [...lineage].filter(([key]) => key.startsWith(`${environment}|`)).map(([key, l]) => [key, l.epic]);
    for (const [id, n] of newest) if (removedBefore(id, n)) newest.delete(id);
    const agentsRead = newest.size ? (earlyAgents ?? readAgents(c)).catch((e) => (orca2.log(`agent list: ${message(e)}`), {})) : {};
    void readTodos(environment, plain);
    const [agents, reads] = await Promise.all([agentsRead, Promise.all([...newest].map(([, { run: run2 }]) => early.get(run2.id) ?? readRun(c, run2, terminals, dispatchCache)))]);
    return { ties, states: new Map([...newest].map(([id, { run: run2, kind }], i) => [id, { ...reads[i], run: run2, terminals, environment, agents, panes, ...kind && { kind } }])) };
  }
  const todoReads = /* @__PURE__ */ new Set();
  async function readTodos(env, sessions2) {
    if (todoReads.has(env)) return;
    todoReads.add(env);
    const before = todos.get(env);
    const lists = await Promise.all(
      [...sessions2].map(async ([handle, r]) => [handle, await viaEnv(env, readTasks(cliFor(env), r.id)).then(stepsOf, () => before?.get(handle) ?? [])])
    );
    todoReads.delete(env);
    todos.set(env, new Map(lists.filter(([, steps]) => steps.length)));
    if (!stopped) publish();
  }
  const idOf = (r) => {
    const named2 = runOfObjective(r.objective, r.id, tm.parse);
    const words = r.objective.split(/\s+/);
    return named2 ? named2.id : words.map((w) => tm.parse(w)?.id).find(Boolean) ?? words.map(jiraLink).find(Boolean);
  };
  const sweptLinks = /* @__PURE__ */ new Map();
  const sweptRuns = /* @__PURE__ */ new Map();
  const take = (m, env) => {
    const v = env ? m.get(env) : void 0;
    if (env) m.delete(env);
    return v;
  };
  let sweeping = null;
  const sweep = () => sweeping ??= sweepAll().finally(() => sweeping = null);
  async function sweepAll() {
    sweepNext = now() + SWEEP_MS;
    const known = new Set(tracked());
    await Promise.all(
      environments.filter((env) => !known.has(env)).map(async (env) => {
        const c = cliFor(env);
        const answered = /* @__PURE__ */ new Set();
        const read = (what, p) => down(env) ? Promise.resolve([]) : within(READ_MS, p()).then(
          (x) => (backoff.delete(env), answered.add(what), x),
          (e) => (failed(env, e, what === "runs" ? "run list" : "worktree list"), [])
        );
        const terminals = down(env) ? null : within(READ_MS, readTerminalList(c));
        terminals?.catch(() => {
        });
        const [links2, all2] = await Promise.all([read("worktrees", () => readLinks(c)), read("runs", () => readRuns(c))]);
        const holds = all2.some((r) => idOf(r)) || links2.some((l) => {
          const repo = repoAt.get(`${env}|${l.path}`) ?? (l.projectId && tm.repoOfProject(l.projectId));
          return linkIds(l, repo).some(mayBeEpic) || !repo && l.issues.length > 0;
        });
        if (holds && !stopped) {
          if (answered.has("worktrees")) sweptLinks.set(env, links2);
          if (answered.has("runs") && terminals) {
            const both = terminals.then((t) => [all2, t]);
            both.catch(() => {
            });
            sweptRuns.set(env, both);
          }
          discovered.add(env);
          void refresh();
        }
      })
    );
  }
  const jiraLink = (word) => {
    const j = parseJiraUrl(word);
    if (j) jiraUrls.set(j.id, j.url);
    return j?.id;
  };
  async function readLinked(force, reads, envs, ok) {
    let tied = false;
    const due = (id, env) => {
      const c = linkCheck.get(id);
      return !c?.epic && (force || !c && !!env && discovered.has(env) && ghDelay === GITHUB_MS || now() >= ghNext && now() >= (c?.next ?? 0));
    };
    const found = /* @__PURE__ */ new Map();
    const held = /* @__PURE__ */ new Map();
    for (const [id, e] of linked) if (e && !envs.includes(e)) found.set(id, e);
    await Promise.all(
      [null, ...envs].map(async (env) => {
        const swept = take(sweptLinks, env);
        let links2 = null;
        if (down(env)) dropDone(pendingLinks, env);
        else if (swept) {
          if (env) pendingLinks.delete(env);
          links2 = swept;
        } else if (!env) links2 = await readLinks(cli2).catch((e) => (lostLinks(env, e), null));
        else {
          const r = await envRead(pendingLinks, env, () => within(READ_MS, readLinks(cliFor(env))), (e) => lostLinks(env, e));
          if (r?.status === "fulfilled") links2 = r.value;
          else if (r) lostLinks(env, r.reason);
        }
        if (!links2) {
          for (const [id, e] of linked) if (e === env) found.set(id, env);
          return;
        }
        linkErrors.delete(env);
        if (env) backoff.delete(env);
        ok.add(`worktrees|${env}`);
        held.set(env, false);
        const parents = /* @__PURE__ */ new Map();
        const epicsAt = /* @__PURE__ */ new Map();
        const check = async (id, isEpic) => {
          const out = checking.has(id);
          if (!out && due(id, env) && !suspect(env)) {
            const asked3 = (async () => {
              try {
                linkCheck.set(id, { epic: await isEpic(), next: now() + LINK_RECHECK_MS });
              } catch (e) {
                if (e instanceof CliError && e.code === "rate_limited") {
                  ghDelay = nextDelay(ghDelay, true);
                  ghNext = now() + ghDelay;
                }
                if (linkCheck.get(id)?.error !== message(e)) orca2.log(`linked ${id}: ${message(e)}`);
                linkCheck.set(id, { epic: false, next: now() + Math.max(ghDelay, LINK_RECHECK_MS), error: message(e) });
              }
            })().finally(() => checking.delete(id));
            checking.set(id, asked3);
          }
          const asked2 = checking.get(id);
          if (asked2 && !(env ? await settles(asked2, out ? 0 : budget()) : (await asked2, true))) void asked2.then(() => void (!stopped && refresh()));
          if (linkCheck.get(id)?.epic) found.set(id, env);
        };
        await Promise.all(links2.filter(links).map(async (l) => {
          const key = `${env}|${l.path}`;
          const repo = repoAt.get(key) ?? (l.projectId && tm.repoOfProject(l.projectId) || (suspect(env) ? null : await repoRead(env, key, l.path)));
          for (const j of l.jira) {
            if (j.url) jiraUrls.set(j.key, j.url);
            if (repo) jiraRepos.set(j.key, /* @__PURE__ */ new Set([...jiraRepos.get(j.key) ?? [], repo]));
            const known = linkCheck.get(j.key);
            if (repo && visible(j.key) && (known?.epic ? ghDue(j.key, false, force) : due(j.key, env))) void headsOf(reads, env, repo);
            await check(j.key, async () => !!await jiraOf(reads, env, j.key));
          }
          const ids = linkIds({ jira: [], issues: l.issues }, repo);
          for (const id of ids) {
            await check(id, async () => {
              const epic2 = await viaEnv(env, tmFor(env).epic(id));
              if (epic2.tickets.length) trackers.set(id, { epic: epic2, at: iso2() });
              return epic2.tickets.length > 0;
            });
          }
          const may = linkIds(l, repo).some(mayBeEpic);
          if (may) held.set(env, true);
          parents.set(l.path, may);
          const epics = [...l.jira.map((j) => j.key), ...ids].filter((id) => linkCheck.get(id)?.epic);
          const epic = epics[0];
          epicsAt.set(l.path, epics);
          for (const run2 of epic ? l.runs : []) {
            tied ||= lineage.get(`${env}|${run2}`)?.epic !== epic;
            lineage.set(`${env}|${run2}`, { epic, path: l.path });
          }
        }));
        trees.set(env, links2.map((l) => ({ id: l.id, path: l.path, parent: l.parent, run: l.run, task: l.task, made: l.runs, epics: epicsAt.get(l.path), identity: l.identity, instanceId: l.instanceId, address: l.address })));
        for (const [key, { path }] of lineage) {
          if (key.startsWith(`${env}|`) && !parents.get(path)) {
            lineage.delete(key);
            tiesRead.delete(key);
            tied = true;
          }
        }
      })
    );
    for (const [env, holds] of held) if (env) holds ? linking.add(env) : linking.delete(env);
    linked = found;
    return tied;
  }
  const ghKey = (id, issue) => issue ? `issue:${id}` : id;
  const ghDue = (id, issue, all2) => all2 || now() >= ghNext || !(issue ? issues : trackers).has(id) && !ghErrors.has(ghKey(id, issue));
  const envFor = (id, issue) => runs.get(id)?.environment ?? (issue ? storedRuns : stored)[id]?.environment ?? (issue || runs.has(id) ? null : linked.get(id)) ?? null;
  function readEarly(reads, force) {
    for (const id of /* @__PURE__ */ new Set([...linked.keys(), ...runs.keys(), ...Object.keys(stored)])) {
      if (!isJiraKey(id) || !visible(id) || !ghDue(id, false, force) || trackerReads.has(id)) continue;
      const env = envFor(id, false);
      if (suspect(env)) continue;
      void jiraOf(reads, env, id);
      for (const repo of jiraRepos.get(id) ?? []) void headsOf(reads, env, repo);
      for (const p of prsSeen.get(id) ?? []) if (p.env === env) void prsOf(reads, env, p.repo, p.heads);
    }
  }
  async function readGitHub(items, all2, reads) {
    const t = now();
    items = items.filter(({ id, issue }) => !trackerReads.has(ghKey(id, issue)) && ghDue(id, issue, all2) && !suspect(envFor(id, issue)));
    if (!items.length) return;
    let rateLimited = false;
    let over = false;
    await Promise.all(
      items.map(async ({ id, issue }) => {
        const env = envFor(id, issue);
        const key = ghKey(id, issue);
        const done = (async () => {
          try {
            const read = (p) => env ? within(READ_MS, p(tmFor(env))) : p(tm);
            if (issue) issues.set(id, { issue: await read((t2) => t2.issue(id)), at: iso2() });
            else if (isJiraKey(id)) trackers.set(id, { epic: await readJira(id, env, reads), at: iso2() });
            else trackers.set(id, { epic: await read((t2) => t2.epic(id)), at: iso2() });
            ghErrors.delete(key);
          } catch (e) {
            const limited = e instanceof CliError && e.code === "rate_limited";
            rateLimited ||= limited;
            if (limited && over) {
              ghDelay = nextDelay(ghDelay, true);
              ghNext = now() + ghDelay;
            }
            const source = e.source ?? "github";
            const command = e instanceof CliError && e.detail.command;
            if (isJiraKey(id) && ghErrors.get(id)?.message !== message(e)) orca2.log(`jira ${id}${command ? ` (${command})` : ""}: ${message(e)}`);
            ghErrors.set(key, { source, message: message(e) });
          }
        })().finally(() => trackerReads.delete(key));
        trackerReads.set(key, done);
        if (!env) await done;
        else if (!await settles(done, pendingRuns.has(env) || pendingLinks.has(env) ? 0 : softMs)) void done.then(() => void (!stopped && refresh()));
      })
    );
    over = true;
    if (all2 || t >= ghNext || rateLimited) {
      ghDelay = nextDelay(ghDelay, rateLimited);
      ghNext = t + ghDelay;
    }
  }
  async function readJira(id, env, reads) {
    const repos = [...jiraRepos.get(id) ?? []];
    for (const repo of repos) void headsOf(reads, env, repo);
    const read = await jiraOf(reads, env, id).catch((e) => {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { source: "jira" });
    });
    if (!read) throw Object.assign(new Error(`${id} is not a Jira epic`), { source: "jira" });
    if (read.tickets.some((t) => !t.subtasks)) orca2.log(`jira ${id}: the subtasks were not read; the last ones stay`);
    const epic = keepSubtasks(read, trackers.get(id)?.epic);
    const seen = [];
    const prs = await Promise.all(
      repos.map(async (repo) => {
        const mine = (await headsOf(reads, env, repo)).filter((h) => epic.tickets.some((t) => prMatches(t.id, h)));
        if (!mine.length) return [];
        seen.push({ env, repo, heads: mine });
        const title = new Map(mine.map((h) => [h.number, h.title]));
        return (await prsOf(reads, env, repo, mine)).map((p) => ({ ...p, title: title.get(p.number) ?? p.title }));
      })
    );
    prsSeen.set(id, seen);
    return withPrs(epic, prs.flat());
  }
  async function tick(forceGh) {
    try {
      await loaded;
      const reads = newReads();
      readEarly(reads, forceGh);
      const began = now();
      const timed = async (go) => {
        const t = now();
        await go();
        return now() - t;
      };
      const locateMs = await timed(() => within(2 * PROBE_MS2, locateFocus()).catch(() => {
      }));
      budgetEnd = Date.now() + softMs;
      if (forceGh || sweepNext === 0 || now() >= sweepNext) void sweep().catch((e) => orca2.log(`sweep: ${message(e)}`));
      const envs = tracked();
      if (forceGh) for (const env of envs) backoff.delete(env);
      let tied = false;
      const ok = /* @__PURE__ */ new Set();
      const held = envs.filter(suspect);
      let [orcaMs, linksMs] = await Promise.all([
        timed(() => readOrca(envs, ok)),
        timed(async () => {
          tied = await readLinked(forceGh, reads, envs, ok);
        }),
        readWork([null, ...envs])
      ]);
      const back = held.filter((env) => !suspect(env));
      if (back.length) await readWork(back);
      for (const env of envs) if (ok.has(`runs|${env}`) && ok.has(`worktrees|${env}`)) discovered.delete(env);
      if (tied) orcaMs += await timed(() => readOrca(envs, ok));
      await adoptTasks();
      const kinds = [...runs].map(([id, s]) => [id, s.kind]);
      const ids = [.../* @__PURE__ */ new Set([...kinds.filter(([, k]) => !k).map(([id]) => id), ...Object.keys(stored), ...linked.keys()])].filter(visible);
      const runIds = [.../* @__PURE__ */ new Set([...kinds.filter(([, k]) => k).map(([id]) => id), ...Object.keys(storedRuns)])].filter(visibleRun);
      const isIssue = (id) => (runs.get(id)?.kind ?? (id.startsWith("task:") ? "task" : "issue")) === "issue";
      const ghMs = await timed(() => readGitHub([...ids.map((id) => ({ id, issue: false })), ...runIds.filter(isIssue).map((id) => ({ id, issue: true }))], forceGh, reads));
      const total = now() - began;
      if (total > slowTickMs) orca2.log(`slow refresh ${total} ms: orca ${locateMs + orcaMs} ms, links ${linksMs} ms, github/jira ${ghMs} ms`);
      const cap = await laneCap();
      const sessionKeys = new Set(Object.keys(sessions));
      const epicRun = (id) => runs.get(id)?.kind ? null : runs.get(id) ?? null;
      const unread = (id) => {
        const env = envFor(id, false);
        const late = () => [...lineage].some(([key, l]) => l.epic === id && tiesRead.get(key) !== id && runsLate.has(key.slice(0, key.indexOf("|"))));
        return !runs.has(id) && (!runsRead.has(env) || orcaErrors.has(env) || linkErrors.has(env) || late());
      };
      const at = /* @__PURE__ */ new Map();
      const inner = new Set(ids.filter((id) => !runs.has(id) && !stored[id] && ids.some((e) => e !== id && trackers.get(e)?.epic?.tickets.some((t) => t.id === id))));
      const started = ids.filter((id) => !inner.has(id));
      const epics = ids.map((id) => {
        const read = trackers.get(id);
        const tracker = read?.epic ?? (isJiraKey(id) ? { id, title: id, url: jiraUrls.get(id) ?? "", kind: "jira", tickets: [] } : { id, title: id, url: tm.parse(id)?.url ?? "", kind: tm.kind, tickets: [] });
        return buildEpic({ unread: unread(id), work: workOf(tracker, epicRun(id), at, started), tracker, run: epicRun(id), stored: stored[id], sessions: sessionKeys, now: now(), cap, lastReadAt: read?.at ?? null, readError: ghErrors.get(id) ?? orcaErrors.get(envFor(id, false)) ?? null });
      });
      ticketAt = at;
      epics.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
      let built = runIds.map((id) => {
        const state = runs.get(id)?.kind ? runs.get(id) : null;
        const issue = isIssue(id);
        const read = issue ? issues.get(id) : void 0;
        return buildRun({
          id,
          kind: issue ? "issue" : "task",
          title: state && runOfObjective(state.run.objective, state.run.id, tm.parse)?.title || "",
          issue: read?.issue ?? null,
          run: state,
          stored: storedRuns[id],
          sessions: sessionKeys,
          now: now(),
          lastReadAt: read?.at ?? null,
          readError: (issue ? ghErrors.get(ghKey(id, true)) : void 0) ?? orcaErrors.get(envFor(id, true)) ?? null
        });
      });
      built.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
      const { events, next } = diffActivity(snapshot, epics.filter((e) => trackers.has(e.id) && !unread(e.id)), iso2());
      for (const id of ids) if (unread(id) && snapshot[id]) next[id] = snapshot[id];
      for (const id of Object.keys(next)) if (!visible(id)) delete next[id];
      if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
        snapshot = next;
        await save("snapshot", snapshot);
      }
      const diffed = diffRuns(runSnapshot, built.filter((r) => r.kind === "task" || issues.has(r.id)), iso2());
      for (const id of Object.keys(diffed.next)) if (!visibleRun(id)) delete diffed.next[id];
      if (JSON.stringify(diffed.next) !== JSON.stringify(runSnapshot)) {
        runSnapshot = diffed.next;
        await save("runSnapshot", runSnapshot);
      }
      built = built.map((r) => withStepStarts(r, runSnapshot[r.id]));
      if (events.length || diffed.events.length) {
        activity = appendActivity(activity, [...diffed.events, ...events]);
        await save("activity", activity);
      }
      const shown = new Set(ids);
      const shownRuns = new Set(runIds);
      const inUse = epics.reduce((n, e) => n + (inner.has(e.id) ? 0 : e.counts.activeLanes), 0) + built.reduce((n, r) => n + r.lanes.filter((l) => l.holdsLane).length, 0);
      all = {
        epics,
        runs: built,
        // Filled by `publish`: they follow the focus.
        workspaces: [],
        lanes: { inUse, cap },
        activity: activity.filter(
          (a) => isRunEvent(a) ? shownRuns.has(a.runId) && a.at > (storedRuns[a.runId]?.removed ?? "") : shown.has(a.epicId) && a.at > (stored[a.epicId]?.removed ?? "")
        )
      };
      const merged = new Map(Object.entries(homes));
      for (const [id, open] of homesOf(runs)) merged.set(id, [...new Map([...merged.get(id) ?? [], ...open].map((h) => [`${h.env}|${h.worktreeId}|${h.path}`, h])).values()]);
      const kept = Object.fromEntries([...merged].filter(([id]) => shown.has(id) || shownRuns.has(id)));
      if (JSON.stringify(kept) !== JSON.stringify(homes)) {
        homes = kept;
        await save("homes", homes);
      }
      hasAll = true;
      publish();
      if (!stopped) void Promise.all([showStatusBar(all.epics, all.runs), notify(all.epics, all.runs)]);
    } catch (e) {
      orca2.log(`refresh: ${message(e)}`);
    }
  }
  async function readWork(envs) {
    await Promise.all(
      envs.map(async (env) => {
        if (suspect(env)) return;
        const out = spaceReads.get(env);
        const read = out ?? viaEnv(env, readSpaces(cliFor(env), env)).then(
          (rows) => void (spaces.set(env, rows), spaceAt.set(env, now()), spaceErrors.delete(env)),
          (e) => {
            if (spaceErrors.get(env) !== message(e)) orca2.log(`worktree ps${env ? ` (${env})` : ""}: ${message(e)}`);
            spaceErrors.set(env, message(e));
          }
        ).finally(() => spaceReads.delete(env));
        spaceReads.set(env, read);
        if (!env) return read;
        if (!await settles(read, out ? 0 : budget())) void read.then(() => !stopped && publish());
      })
    );
  }
  const treeOf = (s) => trees.get(s.env)?.find((t) => t.id === s.id);
  const atCoordinator = (run2, s) => {
    const pane = run2?.run.coordinator ? run2.panes?.[run2.run.coordinator] : void 0;
    return !!pane && (run2.environment ?? null) === s.env && (pane.worktreeId === s.id || pane.path === s.path);
  };
  function workOf(tracker, run2, at, started) {
    const found = /* @__PURE__ */ new Map();
    const add = (id, s) => found.set(id, [...found.get(id) ?? [], s]);
    const parentOf = new Map(tracker.tickets.filter((t) => !started.includes(t.id)).flatMap((t) => (t.subtasks ?? []).map((s) => [s.id, t.id])));
    const subtasks = tracker.tickets.flatMap((t) => t.subtasks ?? []).filter((s) => parentOf.has(s.id)).map((s) => ({ ...s, prs: [] }));
    for (const [env, rows] of spaces) {
      const ties = (s) => {
        const t = treeOf(s);
        return !!t?.epics?.includes(tracker.id) || !!t?.run && (t.run === run2?.run.id || lineage.get(`${env}|${t.run}`)?.epic === tracker.id) || atCoordinator(run2, s);
      };
      const repos = new Set(rows.filter(ties).map((s) => s.repoId));
      for (const s of rows) {
        if (!s.repoId || !repos.has(s.repoId)) continue;
        const task = treeOf(s)?.task;
        const title = task ? run2?.tasks.find((t) => t.id === task)?.title : null;
        const link = { linked: s.linked, branch: null, pr: null };
        const ticket = ticketFor(link, tracker.tickets) ?? ticketFor(link, subtasks) ?? ticketFor(s, tracker.tickets, title) ?? ticketFor(s, subtasks, title);
        if (!ticket) continue;
        const parent = parentOf.get(ticket.id);
        add(ticket.id, s);
        if (parent) add(parent, s);
        at.set(spaceKey(s), [...at.get(spaceKey(s)) ?? [], { epic: tracker.id, ticket: parent ?? ticket.id }]);
      }
    }
    return new Map([...found].map(([id, own]) => [id, { agent: topAgent(own.flatMap((s) => s.agents)), lastOutputAt: Math.max(0, ...own.map((s) => s.lastOutputAt ?? 0)) || null, pr: own.map((s) => prNow(s.pr)).find(Boolean) ?? null }]));
  }
  const cards = /* @__PURE__ */ new Map();
  const asked = /* @__PURE__ */ new Set();
  const canAsk = (s) => {
    const terminal = topAgent(s.agents)?.terminal;
    return !!terminal && ![...runs.values()].some((r) => (r.environment ?? null) === s.env && r.run.coordinator === terminal);
  };
  function workspacesOf(mine) {
    cards.clear();
    return familyOf(focus, spaces).flatMap((s, i) => {
      const add = (own, shownIn, id = spaceKey(s)) => {
        cards.set(id, own);
        const steps = own.agents.map((a) => a.terminal && todos.get(s.env)?.get(a.terminal)).find(Boolean);
        return { ...workspaceOf(own, i === 0, shownIn), id, ...steps ? { steps } : canAsk(own) ? { todo: asked.has(`${s.env}|${topAgent(own.agents).terminal}`) ? "asked" : "ask" } : {} };
      };
      const at = ticketAt.get(spaceKey(s))?.find((a) => mine.has(a.epic));
      const ticket = at ? all.epics.find((e) => e.id === at.epic)?.tickets.find((t) => t.id === at.ticket) : void 0;
      const closed = (ticket?.state === "Merged" || ticket?.state === "Canceled") && s.agents.some((a) => a.state !== "Idle");
      const asks = ticket?.state === "Failed" && s.agents.some((a) => a.state === "Needs you");
      if (ticket) return [add(s, closed || asks ? null : ticket.id)];
      const wasHome = (id) => !s.agents.length && !!homes[id]?.some((h) => h.env === s.env && (h.worktreeId === s.id || h.path === s.path));
      const home = all.runs.find((r) => mine.has(r.id) && (atCoordinator(runs.get(r.id), s) || wasHome(r.id))) ?? all.epics.find((e) => mine.has(e.id) && (treeOf(s)?.epics?.includes(e.id) || atCoordinator(runs.get(e.id), s)));
      if (!home) return s.agents.length || s.pr || s.issue ? [add(s, null)] : [];
      const state = runs.get(home.id);
      const pane = state?.run.coordinator ? state.panes?.[state.run.coordinator]?.paneKey : null;
      const first = topAgent(s.agents);
      const isOwn = (a) => !state ? a === first : a.terminal === state.run.coordinator || !!pane && a.paneKey === pane;
      const others = s.agents.filter((a) => !isOwn(a));
      return [
        add({ ...s, agents: s.agents.filter(isOwn) }, home.id),
        ...others.length ? [add({ ...s, agents: others, issue: null, pr: null }, null, `${spaceKey(s)}|others`)] : []
      ];
    });
  }
  function workspacesError() {
    if (!focus) return null;
    const [root] = familyOf(focus, spaces);
    const env = root ? root.env : resolved(focus, trees).env;
    const failed2 = env === void 0 ? [...spaceErrors.keys()][0] : env;
    if (failed2 === void 0 || !spaceErrors.has(failed2)) return null;
    const at = spaceAt.get(failed2);
    return { lastReadAt: at ? new Date(at).toISOString() : null };
  }
  function publish() {
    if (!hasAll) return;
    const mine = owned(focus, {
      runs,
      trees,
      lineage,
      homes: Object.entries(homes),
      starts: [...Object.entries(stored), ...Object.entries(storedRuns)].map(([id, s]) => [id, s.workspace])
    });
    model = {
      epics: all.epics.filter((e) => mine.has(e.id)),
      runs: all.runs.filter((r) => mine.has(r.id)),
      workspaces: workspacesOf(mine),
      workspacesError: workspacesError(),
      lanes: all.lanes,
      activity: all.activity.filter((a) => mine.has(isRunEvent(a) ? a.runId : a.epicId))
    };
    const json = JSON.stringify(model);
    if (json !== posted && !stopped) {
      posted = json;
      orca2.panels.post("epics.changed", model);
    }
  }
  async function adoptTasks() {
    const fresh = pendingTasks.filter((p) => now() - Date.parse(p.at) < START_GRACE_MS);
    let changed = fresh.length !== pendingTasks.length;
    const made = [...runs].filter(([id, s]) => s.kind === "task" && !storedRuns[id]).sort(([, a], [, b]) => a.run.createdAt.localeCompare(b.run.createdAt));
    for (const [id, s] of made) {
      const i = fresh.findIndex((p) => p.at <= s.run.createdAt);
      if (i < 0) continue;
      storedRuns[id] = { startedAt: fresh[i].at, startedBy: "start", ...fresh[i].workspace ? { workspace: fresh[i].workspace } : {} };
      fresh.splice(i, 1);
      changed = true;
      await save("runs", storedRuns);
    }
    if (changed) {
      pendingTasks = fresh;
      await save("pendingTasks", pendingTasks);
    }
  }
  let running = null;
  let queued = null;
  let queuedGh = false;
  function refresh(gh = false) {
    if (!running) {
      running = tick(gh).finally(() => {
        running = null;
      });
      return running;
    }
    queuedGh ||= gh;
    queued ??= running.then(() => {
      const g = queuedGh;
      queued = null;
      queuedGh = false;
      return refresh(g);
    });
    return queued;
  }
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(() => void refresh().finally(schedule), POLL_MS);
    timer.unref?.();
  };
  void showStatusBar([]);
  const ready = refresh();
  void ready.finally(schedule);
  orca2.events.on("agent.status.changed", async (e) => {
    if (e.sessionId && sessions[e.paneKey]?.sessionId !== e.sessionId) {
      sessions[e.paneKey] = { sessionId: e.sessionId, workspaceId: e.workspaceListId ?? e.workspaceId };
      const keys = Object.keys(sessions);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SESSIONS))) delete sessions[k];
      await save("sessions", sessions);
    }
    await refresh();
  });
  const ticketOf = (given) => {
    const ticketId = tm.parse(given)?.id ?? given;
    for (const epic of all.epics) {
      const ticket = epic.tickets.find((t) => t.id === ticketId);
      if (ticket) return { epic, ticket, run: runs.get(epic.id) ?? null };
    }
    return null;
  };
  const isRunning = (e) => e.hasOrchestrator && e.end === "running";
  orca2.panels.handle("epics.get", async () => {
    await ready;
    return model;
  });
  orca2.panels.handle("epics.refresh", async () => {
    await refresh(true);
    return model;
  });
  const focused = async () => {
    const ctx = await orca2.host.call("workspace.readContext", {});
    if (!ctx?.workspaceId) return null;
    const { workspaces } = await orca2.host.call("workspace.list", {});
    const parsed = (/^identity:wt2:(.+):[^:]+$/.exec(ctx.workspaceId) ?? /^identity:([^/]+)\//.exec(ctx.workspaceId))?.[1] ?? null;
    const host = parsed === "local" ? null : parsed;
    const identity = ctx.workspaceId.startsWith("identity:");
    const byId = workspaces.find((w) => w.id === ctx.workspaceId);
    const named2 = workspaces.filter((w) => w.branch === ctx.branch && w.name === ctx.displayName);
    const byName = named2.find((w) => !host || w.hostId === host);
    const row = byId ?? byName ?? (host ? named2.find((w) => !w.hostId) : void 0);
    const rowId = (byId ?? (host ? byName : void 0))?.id ?? ctx.workspaceId;
    const known = identity && !byId ? resolved({ workspaceId: ctx.workspaceId, rowId, path: null }, trees).path : null;
    return { workspaceId: ctx.workspaceId, rowId, path: known ?? row?.path ?? ctx.workspaceId.split("::")[1] ?? null, hostId: row?.hostId, remote: identity && !byId };
  };
  const onThisComputer = (ws) => !ws.remote && (!ws.hostId || ws.hostId === "local") && !!ws.path && isHere(ws.path);
  const repoHere = async (ws) => {
    if (!onThisComputer(ws)) {
      const { projectId, environment } = await where(ws.workspaceId).catch((e) => {
        throw e instanceof CliError && e.code === "not_found" ? new CliError("failed", e.message) : e;
      });
      const repo = projectId ? tm.repoOfProject(projectId) : null;
      return repo ?? (environment && ws.path ? tmFor(environment).repoOf(ws.path).catch(() => null) : null);
    }
    return ws.path ? tm.repoOf(ws.path) : null;
  };
  const where = async (workspaceId) => {
    await loaded;
    const found = located.get(workspaceId) ?? await locate(cli2, workspaceId, void 0, down);
    located.set(workspaceId, found);
    lostUntil.delete(workspaceId);
    if (found.environment && !environments.includes(found.environment)) {
      environments = [...environments, found.environment];
      await save("environments", environments);
    }
    return found;
  };
  async function locateFocus() {
    const seq = focusSeq;
    const ws = await focused().catch(() => void 0);
    const here = !ws || onThisComputer(ws);
    const at = () => ws && resolved({ workspaceId: ws.workspaceId, rowId: ws.rowId, path: ws.path, env: here ? null : located.get(ws.workspaceId)?.environment }, trees);
    const env = () => at()?.env;
    const take2 = () => {
      if (ws === void 0) return;
      if (seq !== focusSeq && ws?.workspaceId !== focus?.workspaceId) return void (focusRead = true, refresh());
      focus = at() ?? null;
      if (focus) focusSeen.set(focus.workspaceId, focus);
      focusRead = true;
    };
    focusEnv = env() ?? null;
    take2();
    if (here || located.has(ws.workspaceId) || now() < (lostUntil.get(ws.workspaceId) ?? 0)) return;
    lostUntil.set(ws.workspaceId, now() + POLL_MS);
    await where(ws.workspaceId).catch(() => null);
    focusEnv = env() ?? null;
    take2();
  }
  orca2.events.on("workspace.changed", ({ context }) => {
    const id = context?.workspaceId ?? null;
    if (id === (focus?.workspaceId ?? null)) return;
    focusSeq++;
    focus = id ? resolved(focusSeen.get(id) ?? { workspaceId: id, rowId: id, path: null }, trees) : null;
    if (focus) focusSeen.set(id, focus);
    publish();
    if (focusRead) void refresh();
  });
  async function openList(list) {
    try {
      const ws = await focused();
      if (!ws) return { error: "no_workspace", reason: "No workspace is focused." };
      const repo = await repoHere(ws);
      if (!repo) return { error: "no_workspace", reason: "The focused workspace is not a GitHub repo." };
      const env = onThisComputer(ws) ? null : located.get(ws.workspaceId)?.environment ?? null;
      return { items: await list(tmFor(env), repo), repo };
    } catch (e) {
      return { error: e instanceof CliError ? e.code : "failed", reason: message(e) };
    }
  }
  orca2.panels.handle("epics.open", async () => {
    const got = await openList((t, repo) => t.openEpics(repo));
    return "error" in got ? got : { epics: got.items, running: all.epics.filter(isRunning).map((e) => e.id), repo: got.repo };
  });
  const sessionLive = (id) => {
    const s = runs.get(id);
    return !!s?.kind && !!s.run.coordinator && s.run.coordinator in s.terminals;
  };
  orca2.panels.handle("issues.open", async () => {
    const got = await openList((t, repo) => t.openIssues(repo));
    return "error" in got ? got : { issues: got.items, running: all.runs.filter((r) => sessionLive(r.id)).map((r) => r.id), repo: got.repo };
  });
  async function focusedHere(none) {
    let ws = null;
    try {
      ws = await focused();
    } catch {
    }
    if (!ws) return { error: "no_workspace", reason: none };
    if (onThisComputer(ws)) return { ws, env: null };
    try {
      return { ws, env: (await where(ws.workspaceId)).environment };
    } catch (e) {
      return { error: "no_workspace", reason: message(e) };
    }
  }
  async function notIn(ws, repo) {
    let here = null;
    try {
      here = await repoHere(ws);
    } catch (e) {
      if (e instanceof CliError && e.code !== "failed") return { error: e.code, reason: message(e) };
      if (!onThisComputer(ws)) return { error: "no_workspace", reason: message(e) };
    }
    return here?.toLowerCase() === repo.toLowerCase() ? null : { error: "no_workspace", reason: `The focused workspace is ${here ?? "not a GitHub repo"}. Open a workspace of ${repo} first.` };
  }
  const justStarted = (mine, run2) => !!mine?.startedAt && now() - Date.parse(mine.startedAt) < START_GRACE_MS && !(run2 && run2.run.createdAt >= mine.startedAt);
  async function launch(ws, prompt) {
    let reason = "";
    for (const workspaceId of /* @__PURE__ */ new Set([ws.rowId, ws.workspaceId])) {
      try {
        await orca2.host.call("agent.launch", { workspaceId, agent: "claude", prompt });
        return null;
      } catch (e) {
        orca2.log(`agent.launch ${workspaceId}: ${message(e)}`);
        reason = message(e);
        if (!/no workspace/i.test(reason)) break;
      }
    }
    return { error: "launch_failed", reason };
  }
  const starting = /* @__PURE__ */ new Set();
  async function once(id, go) {
    if (starting.has(id)) return { error: "already_running", reason: `${id} is starting.` };
    starting.add(id);
    try {
      return await go();
    } finally {
      starting.delete(id);
    }
  }
  orca2.panels.handle("epic.start", async ({ epicId, notes }) => {
    const parsed = tm.parse(epicId);
    if (!parsed) return { error: "invalid_epic", reason: `Not an epic link or id: ${epicId}` };
    return once(parsed.id, () => startEpic(parsed, notes));
  });
  async function startEpic(parsed, notes) {
    const here = await focusedHere("Open a workspace of the epic\u2019s repo first.");
    if ("error" in here) return here;
    const { ws, env } = here;
    let epic;
    try {
      epic = await tmFor(env).epic(parsed.id);
    } catch (e) {
      return { error: e instanceof CliError && e.code === "rate_limited" ? "rate_limited" : "invalid_epic", reason: message(e) };
    }
    if (!epic.tickets.length) return { error: "invalid_epic", reason: `${parsed.id} has no sub-issues.` };
    if (all.epics.some((e) => e.id === parsed.id && isRunning(e))) return { error: "already_running", reason: `${parsed.id} already has an orchestrator.` };
    const mine = stored[parsed.id];
    if (justStarted(mine, runs.get(parsed.id))) return { error: "already_running", reason: `${parsed.id} was started a moment ago.` };
    const wrong = await notIn(ws, parsed.id.slice(0, parsed.id.lastIndexOf("#")));
    if (wrong) return wrong;
    const skill2 = await orchestratorSkill();
    const at = iso2();
    const failed2 = await launch(ws, promptFor(epic.url, { skill: skill2, cap: await laneCap(), notes }));
    if (failed2) return failed2;
    trackers.set(parsed.id, { epic, at: iso2() });
    ghErrors.delete(parsed.id);
    stored[parsed.id] = { startedAt: at, startedBy: "start-epic", workspace: ws.workspaceId, ...mine?.removed ? { removed: mine.removed } : {}, ...env ? { environment: env } : {} };
    await save("epics", stored);
    await refresh();
    return { started: true };
  }
  orca2.panels.handle("run.start", async (input) => {
    if (input.kind === "task") {
      const text = input.text?.trim();
      if (!text) return { error: "invalid_task", reason: "Describe the task." };
      return once(`task:${text}`, () => startTask(text, input.notes));
    }
    const parsed = tm.parse(input.issueId ?? "");
    if (!parsed) return { error: "invalid_issue", reason: `Not an issue link or id: ${input.issueId}` };
    return once(parsed.id, () => startIssue(parsed.id, input.notes));
  });
  async function startIssue(id, notes) {
    const here = await focusedHere("Open a workspace of the issue\u2019s repo first.");
    if ("error" in here) return here;
    const { ws, env } = here;
    let issue;
    try {
      issue = await tmFor(env).issue(id);
    } catch (e) {
      return { error: e instanceof CliError && e.code === "rate_limited" ? "rate_limited" : "invalid_issue", reason: message(e) };
    }
    if (!issue.open) return { error: "invalid_issue", reason: `${id} is closed.` };
    if (issue.epic) return { error: "invalid_issue", reason: "This issue is an epic. Use the Epic tab." };
    if (sessionLive(id)) return { error: "already_running", reason: `${id} already has a session.` };
    const mine = storedRuns[id];
    if (justStarted(mine, runs.get(id))) return { error: "already_running", reason: `${id} was started a moment ago.` };
    const wrong = await notIn(ws, id.slice(0, id.lastIndexOf("#")));
    if (wrong) return wrong;
    const at = iso2();
    const failed2 = await launch(ws, runPromptFor({ kind: "issue", url: issue.url, number: issue.number, title: issue.title }, notes));
    if (failed2) return failed2;
    issues.set(id, { issue, at: iso2() });
    ghErrors.delete(ghKey(id, true));
    storedRuns[id] = { startedAt: at, startedBy: "start", workspace: ws.workspaceId, ...mine?.removed ? { removed: mine.removed } : {}, ...env ? { environment: env } : {} };
    await save("runs", storedRuns);
    await refresh();
    return { started: true };
  }
  async function startTask(text, notes) {
    if (pendingTasks.some((p) => p.text === text && now() - Date.parse(p.at) < START_GRACE_MS)) return { error: "already_running", reason: "This task was started a moment ago." };
    const here = await focusedHere("Open a workspace first.");
    if ("error" in here) return here;
    const at = iso2();
    const failed2 = await launch(here.ws, runPromptFor({ kind: "task", text }, notes));
    if (failed2) return failed2;
    pendingTasks = [...pendingTasks, { text, at, workspace: here.ws.workspaceId }];
    await save("pendingTasks", pendingTasks);
    await refresh();
    return { started: true };
  }
  orca2.panels.handle("epic.remove", async ({ epicId: given }) => {
    const epicId = tm.parse(given)?.id ?? given;
    stored[epicId] = { removed: iso2() };
    delete snapshot[epicId];
    await save("epics", stored);
    await save("snapshot", snapshot);
    await refresh();
    return { removed: true };
  });
  orca2.panels.handle("run.remove", async ({ runId: given }) => {
    const runId = given.startsWith("task:") ? given : tm.parse(given)?.id ?? given;
    storedRuns[runId] = { removed: iso2() };
    delete runSnapshot[runId];
    await save("runs", storedRuns);
    await save("runSnapshot", runSnapshot);
    await refresh();
    return { removed: true };
  });
  const runState2 = (given) => {
    const s = runs.get(given.startsWith("task:") ? given : tm.parse(given)?.id ?? given);
    return s?.kind ? s : null;
  };
  const laneWorker = (s, taskId) => {
    const tries = s.workers.filter((w) => w.taskId === taskId);
    return tries.find((w) => w.dispatchId === s.tasks.find((t) => t.id === taskId)?.dispatchId) ?? tries.at(-1) ?? null;
  };
  async function answer(run2, worker, text, none) {
    const ask = worker && questionOf(run2, worker)?.replySupported ? currentAsks(run2, worker).find((a) => a.kind === "question") : void 0;
    if (!ask || !run2.run.coordinator) return { sent: false, reason: none };
    try {
      await orca(cliFor(run2.environment), ["orchestration", "reply", "--id", ask.id, "--body", text, "--from", run2.run.coordinator]);
    } catch (e) {
      return { sent: false, reason: message(e) };
    }
    void refresh();
    return { sent: true };
  }
  orca2.panels.handle("reply.send", async ({ ticketId, runId, laneId, text }) => {
    if (!text?.trim()) return { sent: false, reason: "The reply is empty." };
    if (runId) {
      const s = runState2(runId);
      const none = "This run has no question to answer here. Open its session to reply.";
      if (!s) return { sent: false, reason: none };
      const workers = laneId ? [laneWorker(s, laneId)] : s.tasks.map((t) => laneWorker(s, t.id));
      return answer(s, workers.find((w) => w && questionOf(s, w)?.replySupported) ?? null, text, none);
    }
    const found = ticketOf(ticketId ?? "");
    if (!found?.run || !found.ticket.question?.replySupported) return { sent: false, reason: "This ticket has no question to answer." };
    return answer(found.run, laneOf(found.run, found.ticket).worker, text, "This ticket has no question to answer.");
  });
  async function show(environment, handle, paneKey, reason) {
    if (handle) {
      try {
        await orca(cliFor(environment), ["terminal", "switch", "--terminal", handle]);
        return { opened: true };
      } catch (e) {
        reason = message(e);
      }
    }
    const session = paneKey ? sessions[paneKey] : void 0;
    if (session?.workspaceId) {
      try {
        await orca2.host.call("agent.resume", { workspaceId: session.workspaceId, agent: "claude", sessionId: session.sessionId });
        return { opened: true };
      } catch (e) {
        reason = message(e);
      }
    }
    return { opened: false, reason };
  }
  const showAgent = (own) => {
    const agent = topAgent(own.flatMap((s) => s.agents));
    return agent?.terminal ? show(own.find((s) => s.agents.includes(agent)).env, agent.terminal, agent.paneKey, "") : null;
  };
  orca2.panels.handle("session.open", async ({ kind, ticketId, epicId, runId, laneId, workspaceId }) => {
    const everywhere = [...spaces.values()].flat();
    if (kind === "workspace") return showAgent([...cards].filter(([id]) => id === workspaceId).map(([, s]) => s)) ?? { opened: false, reason: "This workspace has no session." };
    if (runId) {
      const s = runState2(runId);
      if (kind === "lane") {
        const w = s && laneId ? laneWorker(s, laneId) : null;
        return show(s?.environment, w?.terminal, w && s?.dispatches[w.dispatchId]?.paneKey, "This lane has no session.");
      }
      const handle2 = s?.run.coordinator;
      return show(s?.environment, handle2, handle2 ? s?.panes?.[handle2]?.paneKey : null, "This run has no session.");
    }
    const found = kind === "lane" && ticketId ? ticketOf(ticketId) : null;
    const here = found && showAgent(everywhere.filter((s) => ticketAt.get(spaceKey(s))?.some((a) => a.ticket === found.ticket.id)));
    if (here) return here;
    const lane = found?.run ? laneOf(found.run, found.ticket).worker : null;
    const handleRun = kind === "lane" ? found?.run : epicId ? runs.get(tm.parse(epicId)?.id ?? epicId) : null;
    const handle = kind === "lane" ? lane?.terminal : handleRun?.run.coordinator;
    const paneKey = lane && found?.run?.dispatches[lane.dispatchId]?.paneKey;
    return show(handleRun?.environment, handle, paneKey, kind === "lane" ? "This ticket has no lane session." : "This epic has no orchestrator session.");
  });
  orca2.panels.handle("steps.ask", async ({ workspaceId }) => {
    const card = cards.get(workspaceId);
    const terminal = card && topAgent(card.agents)?.terminal;
    const none = { sent: false, reason: "This workspace has no session." };
    if (!terminal) return none;
    if (!canAsk(card)) return { sent: false, reason: "This session already has a list." };
    try {
      const c = cliFor(card.env);
      const [rows, { panes }] = await viaEnv(card.env, Promise.all([readSpaces(c, card.env), readTerminalList(c)]));
      const agent = rows.flatMap((s) => s.agents).find((a) => a.terminal === terminal);
      if (!agent || !panes[terminal]?.agent) return none;
      if (agent.state === "Needs you") return { sent: false, reason: "The session waits for you. Answer it first." };
      await orca(c, ["terminal", "send", "--terminal", terminal, "--text", ASK_STEPS, "--enter"]);
      asked.add(`${card.env}|${terminal}`);
      publish();
      return { sent: true };
    } catch (e) {
      return { sent: false, reason: message(e) };
    }
  });
  orca2.panels.handle("link.open", async ({ url }) => {
    if (!/^https?:\/\//i.test(url ?? "")) return { opened: false, reason: "Not a web link." };
    if (!focus) return { opened: false, reason: "No workspace is focused." };
    const [row] = familyOf(focus, spaces);
    const at = resolved(focus, trees);
    const env = row ? row.env : at.env;
    if (down(env)) return { opened: false, reason: "This host does not answer." };
    try {
      const to = ["--url", url, "--worktree", selectorOf(row?.id ?? at.workspaceId)];
      const create = ["tab", "create", ...to, "--focus"];
      const onHost = (tool, args) => cli2(tool, args, { environment: env });
      const open = env ? orca(onHost, create).catch((e) => orca(cliFor(env), ["open-url", ...to]).catch(() => Promise.reject(e))) : orca(cli2, create);
      await within(LINK_MS, open);
      return { opened: true };
    } catch (e) {
      orca2.log(`link: ${message(e)}`);
      return { opened: false, reason: message(e) };
    }
  });
  orca2.panels.handle("settings.skill", async () => ({ skill: await orchestratorSkill() }));
  registerStartEpic(orca2);
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    }
  };
}

// src/worker/skill-install.ts
import { createHash } from "node:crypto";
import { existsSync as existsSync3, lstatSync as lstatSync2, mkdirSync, readdirSync as readdirSync2, readFileSync as readFileSync2, realpathSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync as writeFileSync2 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { dirname, isAbsolute, join as join2, relative } from "node:path";
var NAME = "run-epic";
var HASH_KEY = "skill.runEpic.sha256";
var AGENT_SKILL_DIRS = [
  { segments: [".claude", "skills"], homeEnv: "CLAUDE_CONFIG_DIR" },
  { segments: [".cursor", "skills"] },
  { segments: [".factory", "skills"] },
  { segments: [".continue", "skills"] },
  { segments: [".trae-cn", "skills"] },
  { segments: [".grok", "skills"], homeEnv: "GROK_HOME" },
  { segments: [".augment", "skills"] },
  { segments: [".zcode", "skills"] },
  { segments: [".codebuddy", "skills"] },
  { segments: [".kiro", "skills"], homeEnv: "KIRO_HOME" },
  { segments: [".gemini", "config", "skills"] },
  { segments: [".openclaude", "skills"], homeEnv: "OPENCLAUDE_CONFIG_DIR" }
];
var sha = (text) => createHash("sha256").update(text).digest("hex");
var message2 = (e) => e instanceof Error ? e.message : String(e);
var present = (path) => {
  try {
    lstatSync2(path);
    return true;
  } catch {
    return false;
  }
};
var skillsRoot = (home, { segments, homeEnv }, env) => {
  const moved = homeEnv && env[homeEnv]?.trim();
  return moved && isAbsolute(moved) ? join2(moved, "skills") : join2(home, ...segments);
};
async function syncSkill(host, home, text = SKILL_MD, env = process.env) {
  let dir;
  let roots;
  try {
    home ??= homedir2();
    roots = AGENT_SKILL_DIRS.map((agent) => skillsRoot(home, agent, env));
    dir = join2(home, ".agents", "skills", NAME);
    const file = join2(dir, "SKILL.md");
    const current = existsSync3(file) ? readFileSync2(file, "utf8") : null;
    if (current !== text) {
      const stored = await host.storage.get(HASH_KEY);
      const foreign = current === null ? stored == null && existsSync3(dir) && readdirSync2(dir).some((f) => f !== "SKILL.md.tmp" && !f.startsWith(".")) : sha(current) !== stored;
      if (foreign) {
        host.log(`run-epic skill: ${dir} is not the copy this plugin wrote, so it stays as it is`);
        return;
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync2(`${file}.tmp`, text);
      renameSync(`${file}.tmp`, file);
    }
    await host.storage.set(HASH_KEY, sha(text));
  } catch (e) {
    host.log(`run-epic skill: ${message2(e)}`);
    return;
  }
  for (const root of roots) {
    const link = join2(root, NAME);
    try {
      if (!existsSync3(dirname(root)) || present(link)) continue;
      mkdirSync(root, { recursive: true });
      if (process.platform === "win32") symlinkSync(dir, link, "junction");
      else symlinkSync(relative(realpathSync(root), realpathSync(dir)), link, "dir");
    } catch (e) {
      host.log(`run-epic skill: ${link}: ${message2(e)}`);
    }
  }
}
function removeSkill(host, home, text = SKILL_MD, env = process.env) {
  try {
    home ??= homedir2();
    const dir = join2(home, ".agents", "skills", NAME);
    const file = join2(dir, "SKILL.md");
    if (!existsSync3(file) || readFileSync2(file, "utf8") !== text) return;
    const real = realpathSync(dir);
    for (const agent of AGENT_SKILL_DIRS) {
      const link = join2(skillsRoot(home, agent, env), NAME);
      try {
        if (lstatSync2(link).isSymbolicLink() && realpathSync(link) === real) unlinkSync(link);
      } catch {
      }
    }
    unlinkSync(file);
    if (readdirSync2(dir).length === 0) rmdirSync(dir);
  } catch (e) {
    host.log(`run-epic skill: ${message2(e)}`);
  }
}

// src/worker.ts
var app;
var cli;
var skill;
function activate(orca2) {
  if (!process.env.ORCA_PLUGIN_CHECK_PANELS && !process.env.NODE_TEST_CONTEXT) void reapMasters();
  cli = createCli();
  app = start(orca2, { cli, now: Date.now });
  if (!process.env.ORCA_PLUGIN_CHECK_PANELS) skill = { installing: syncSkill(orca2).catch(() => {
  }), log: (m) => orca2.log(m) };
}
async function deactivate() {
  app?.stop();
  cli?.stop();
  if (!skill) return;
  const { installing, log } = skill;
  skill = void 0;
  await installing;
  removeSkill({ log });
}
export {
  deactivate,
  activate as default
};
