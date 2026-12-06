// src/worker/app.ts
import { existsSync as existsSync2 } from "node:fs";

// src/worker/start-epic.ts
var PALETTE_TOAST = "Session Activity: press Start epic in the Session Activity tab.";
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
    total: tickets.length,
    mergeReady: n("Merge-ready"),
    needsYou: n("Needs you"),
    stuck: n("Stuck"),
    failed: n("Failed"),
    activeLanes: tickets.filter((t) => t.holdsLane).length,
    cap
  };
}

// src/worker/build.ts
var STUCK_MS = 30 * 6e4;
var MAX_RETRIES = 1;
var lastActivity = (run2, worker) => worker.terminal && run2.terminals[worker.terminal] || null;
var TICKET_IN_TITLE = /#(\d+)/;
var PROFILE_LINE = /^profile:\s*(\S+)\s*·\s*(\S+)\s*·\s*(\S+)/m;
var plannedProfile = (spec) => {
  const m = PROFILE_LINE.exec(spec);
  return m ? { agent: m[1], model: m[2], effort: m[3] } : null;
};
function laneState({ ticket, task, tries, live, needsYou: needsYou2, idleMs }) {
  if (!ticket.open || ticket.prs.find((p) => p.state !== "Closed")?.state === "Merged") return "Merged";
  if (task?.status === "failed" && tries > MAX_RETRIES) return "Failed";
  if (needsYou2) return "Needs you";
  if (live && idleMs !== null && idleMs > STUCK_MS) return "Stuck";
  const pr = ticket.prs.find((p) => p.state === "Open" || p.state === "Draft");
  if (pr?.state === "Open") return reviewState(pr);
  if (live) return "Running";
  if (pr) return "PR open";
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
function questionOf(run2, worker) {
  const mine = currentAsks(run2, worker);
  if (worker.attention.includes("input")) {
    const q = mine.find((a) => a.kind === "question");
    if (q) return { text: q.text, askedAt: q.at, replySupported: run2.run.coordinator !== null };
  }
  const seen = /* @__PURE__ */ new Set();
  for (const a of mine) {
    if (a.kind !== "approval" || seen.has(a.approvalId)) continue;
    seen.add(a.approvalId);
    if (a.open) return { text: a.text, askedAt: a.at, replySupported: false };
  }
  return null;
}
function laneOf(run2, n) {
  const task = run2.tasks.find((x) => Number(TICKET_IN_TITLE.exec(x.title)?.[1]) === n) ?? null;
  const at = (w) => run2.dispatches[w.dispatchId]?.dispatchedAt ?? "";
  const tries = task ? run2.workers.filter((w) => w.taskId === task.id).sort((a, b) => at(a).localeCompare(at(b))) : [];
  const worker = tries.find((w) => w.dispatchId === task?.dispatchId) ?? tries.at(-1) ?? null;
  return { task, tries, worker };
}
function buildTicket(t, run2, sessions, now) {
  const { task, tries, worker } = run2 ? laneOf(run2, t.number) : { task: null, tries: [], worker: null };
  const at = (w) => run2?.dispatches[w.dispatchId]?.dispatchedAt ?? "";
  const dispatch = worker && run2?.dispatches[worker.dispatchId];
  const question = run2 && worker ? questionOf(run2, worker) : null;
  const lastOut = run2 && worker ? lastActivity(run2, worker) : null;
  const planned = task ? plannedProfile(task.spec) : null;
  const state = laneState({ ticket: t, task, tries: tries.length, live: !!worker?.live, needsYou: !!question, idleMs: lastOut === null ? null : now - lastOut });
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
    startedAt: tries[0] ? at(tries[0]) || null : null,
    lastActivityAt: lastOut ? new Date(lastOut).toISOString() : null,
    error: state === "Failed" ? task?.result || "Failed" : null,
    hasSession: !!worker && (!!worker.terminal && worker.terminal in run2.terminals || !!dispatch?.paneKey && sessions.has(dispatch.paneKey)),
    holdsLane: !!worker?.live,
    question
  };
}
function buildEpic({ tracker, run: run2, stored, sessions, now, cap, lastReadAt, readError }) {
  const tickets = tracker.tickets.map((t) => buildTicket(t, run2, sessions, now));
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

// src/worker/cli.ts
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var CliError = class extends Error {
  constructor(code, message3) {
    super(message3);
    this.code = code;
  }
  code;
};
var candidates = (tool) => tool === "orca" ? ["orca", join(homedir(), ".orca/cli/bin/orca")] : ["gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh"];
var run = (file, args, cwd) => new Promise(
  (resolve) => execFile(file, args, { cwd, maxBuffer: 16 << 20, timeout: 3e4 }, (err, stdout, stderr) => {
    if (!err) return resolve({ ok: true, stdout });
    const enoent = err.code === "ENOENT";
    resolve({ ok: false, enoent, message: err.killed ? `${file} timed out` : String(stderr || stdout || err.message).trim() });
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
      throw new CliError(RATE_LIMIT.test(ran.message) ? "rate_limited" : "failed", message3);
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
function createCli({ run: run2 = runJson, sshConfig = readSshConfig } = {}) {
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
  async function overSsh(environment, argv, cwd) {
    let alias = environment;
    try {
      alias = await aliasOf(environment);
      return await run2(["ssh"], [...SSH_OPTIONS, "--", alias, remoteCommand(argv, cwd)]);
    } catch (e) {
      if (!(e instanceof CliError)) throw e;
      throw new CliError(e.code === "rate_limited" ? "rate_limited" : "failed", e.code === "not_found" ? `${e.message} (needed to reach ${alias})` : `${alias}: ${e.message}`);
    }
  }
  return (tool, args, options) => tool === "gh" && options?.environment ? overSsh(options.environment, [tool, ...args], options.cwd) : run2(candidates(tool), args, options?.cwd);
}
var nodeCli = createCli();

// src/worker/contract-copy.ts
var CONTRACT = "# Epic contract\n\nYou are the orchestrator of one epic. The Session Activity panel reads Orca and the task manager to show the owner where every ticket stands, so follow these rules exactly: the panel only sees what they produce.\n\n## Run and tasks\n\n1. Read the epic and its sub-issues. Each sub-issue is one ticket. Read each ticket's \"Blocked by\" links.\n2. Create one run for the epic: `orca orchestration run-create --objective \"<epic link> <epic title>\" --json`. The epic link comes first. One run per epic; never start a second run for the same epic.\n3. Create one task per ticket: `orca orchestration task-create --run <run> --task-title \"#<n> <ticket title>\" --deps '<json array of the task ids it waits on>' --spec-file - --json`. The title starts with `#<n>`, the ticket number. The spec's first line is the planned profile, `profile: <agent> \xB7 <model> \xB7 <effort>`, then the ticket link and what the lane must do.\n4. Pick the profile from the tier table below. Start at most the owner's lane cap of lanes at once (3 unless the owner says otherwise).\n\n| Ticket | Profile |\n|---|---|\n| Mechanical: a rename, a copy change, a config value | `claude \xB7 haiku \xB7 low` |\n| Ordinary: a feature or fix with a clear spec | `claude \xB7 sonnet \xB7 medium` |\n| Hard: design choices left open, many files, a spike | `claude \xB7 opus \xB7 high` |\n\n## Lanes\n\n5. Start each lane when its deps are merged: `orca orchestration worker-start --run <run> --task <task> --agent <agent> --model <model> --effort <effort> --worktree new-top-level --json`, with the profile from its spec line.\n6. Tell every lane to:\n   - work only on its ticket, in its own worktree and branch;\n   - open one PR whose body contains `Closes #<n>` for its ticket, and link it in Orca with `orca worktree set --worktree current --issue <n> --pr <pr number> --json`;\n   - ask with `orca orchestration ask --question \"<question>\" --json` only for a real unknown it cannot settle from the ticket, the code or the repo's rules, then end its turn and wait for the answer;\n   - mark its task done with `orca orchestration task-update` when its PR is merge-ready or merged, or failed with the reason when it cannot finish.\n7. Answer a lane's question yourself when the ticket or the repo settles it. Otherwise leave it for the owner, who answers from the panel.\n\n## Retry and stuck\n\n8. A lane that fails gets one retry, one tier higher: `orca orchestration worker-start --task <task> --retry-of <dispatch id> --agent <agent> --model <model> --effort <effort> --json`. A second failure ends the ticket as failed; do not retry again.\n9. A lane with no activity for 30 minutes is stuck. Read it with `orca orchestration worker-read`; if it waits on something the owner must do, ask the owner, otherwise stop it and retry it as a failure.\n\n## Review and merge\n\n10. Every PR gets a fresh reviewer, a new agent that did not write it. The reviewer posts one PR comment whose first line is `Reviewer: <reviewing|changes requested|approved> \xB7 <N> findings`, and a new comment in that form for every round. The lane fixes the findings and asks for the next round.\n11. A PR is merge-ready when the reviewer approved it and its checks pass. Merge it the way the repo's own rules say (its AGENTS.md, CONTRIBUTING.md or the owner's notes). When they do not allow you to merge, stop at merge-ready and tell the owner which PRs are ready.\n12. The epic is done when every ticket is merged. Close the epic issue only then.\n";
var SKILL_MD = "---\nname: run-epic\ndescription: Runs one epic as its orchestrator under the Session Activity contract, so the panel can follow every ticket. Use when asked to \"run epic <id or link>\" or to orchestrate a GitHub epic's sub-issues with Orca lanes.\n---\n\n# Epic contract\n\nYou are the orchestrator of one epic. The Session Activity panel reads Orca and the task manager to show the owner where every ticket stands, so follow these rules exactly: the panel only sees what they produce.\n\n## Run and tasks\n\n1. Read the epic and its sub-issues. Each sub-issue is one ticket. Read each ticket's \"Blocked by\" links.\n2. Create one run for the epic: `orca orchestration run-create --objective \"<epic link> <epic title>\" --json`. The epic link comes first. One run per epic; never start a second run for the same epic.\n3. Create one task per ticket: `orca orchestration task-create --run <run> --task-title \"#<n> <ticket title>\" --deps '<json array of the task ids it waits on>' --spec-file - --json`. The title starts with `#<n>`, the ticket number. The spec's first line is the planned profile, `profile: <agent> \xB7 <model> \xB7 <effort>`, then the ticket link and what the lane must do.\n4. Pick the profile from the tier table below. Start at most the owner's lane cap of lanes at once (3 unless the owner says otherwise).\n\n| Ticket | Profile |\n|---|---|\n| Mechanical: a rename, a copy change, a config value | `claude \xB7 haiku \xB7 low` |\n| Ordinary: a feature or fix with a clear spec | `claude \xB7 sonnet \xB7 medium` |\n| Hard: design choices left open, many files, a spike | `claude \xB7 opus \xB7 high` |\n\n## Lanes\n\n5. Start each lane when its deps are merged: `orca orchestration worker-start --run <run> --task <task> --agent <agent> --model <model> --effort <effort> --worktree new-top-level --json`, with the profile from its spec line.\n6. Tell every lane to:\n   - work only on its ticket, in its own worktree and branch;\n   - open one PR whose body contains `Closes #<n>` for its ticket, and link it in Orca with `orca worktree set --worktree current --issue <n> --pr <pr number> --json`;\n   - ask with `orca orchestration ask --question \"<question>\" --json` only for a real unknown it cannot settle from the ticket, the code or the repo's rules, then end its turn and wait for the answer;\n   - mark its task done with `orca orchestration task-update` when its PR is merge-ready or merged, or failed with the reason when it cannot finish.\n7. Answer a lane's question yourself when the ticket or the repo settles it. Otherwise leave it for the owner, who answers from the panel.\n\n## Retry and stuck\n\n8. A lane that fails gets one retry, one tier higher: `orca orchestration worker-start --task <task> --retry-of <dispatch id> --agent <agent> --model <model> --effort <effort> --json`. A second failure ends the ticket as failed; do not retry again.\n9. A lane with no activity for 30 minutes is stuck. Read it with `orca orchestration worker-read`; if it waits on something the owner must do, ask the owner, otherwise stop it and retry it as a failure.\n\n## Review and merge\n\n10. Every PR gets a fresh reviewer, a new agent that did not write it. The reviewer posts one PR comment whose first line is `Reviewer: <reviewing|changes requested|approved> \xB7 <N> findings`, and a new comment in that form for every round. The lane fixes the findings and asks for the next round.\n11. A PR is merge-ready when the reviewer approved it and its checks pass. Merge it the way the repo's own rules say (its AGENTS.md, CONTRIBUTING.md or the owner's notes). When they do not allow you to merge, stop at merge-ready and tell the owner which PRs are ready.\n12. The epic is done when every ticket is merged. Close the epic issue only then.\n";

// src/worker/github.ts
var EPIC_QUERY = `query($owner: String!, $repo: String!, $n: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $n) {
      number title url state
      subIssues(first: 50) {
        nodes {
          number title url state
          blockedBy(first: 20) { nodes { number url state } }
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
      blockers: t.blockedBy.nodes.filter((b) => b.state === "OPEN").map((b) => idOf(b.url)),
      prs: t.closedByPullRequestsReferences.nodes.map(toPr).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    }))
  };
}
function gitHub(cli) {
  const repoOf = async (cwd) => (await cli("gh", ["repo", "view", "--json", "nameWithOwner"], { cwd })).nameWithOwner;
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
      return parseEpic(await cli("gh", args));
    },
    repoOf,
    repoOfProject: (projectId) => PROJECT_ID.exec(projectId)?.[1] ?? null,
    async openEpics(nameWithOwner) {
      const [owner, repo] = nameWithOwner.split("/");
      const res = await cli("gh", ["api", "graphql", "-f", `query=${OPEN_EPICS_QUERY}`, "-f", `owner=${owner}`, "-f", `repo=${repo}`]);
      if (res.errors?.length) throw new Error(res.errors[0].message);
      return (res.data?.repository.issues.nodes ?? []).filter((i) => i.subIssuesSummary.total > 0).map((i) => ({ id: `${nameWithOwner}#${i.number}`.toLowerCase(), title: i.title, ticketCount: i.subIssuesSummary.total }));
    }
  };
}

// src/worker/notifications.ts
var hash = (e) => e.id.slice(e.id.lastIndexOf("#"));
var cut = (s, n) => s.length > n ? `${s.slice(0, n - 1)}\u2026` : s;
function noticesFor(epics) {
  return epics.flatMap((e) => {
    const lanes = e.tickets.flatMap((t) => {
      if (t.state === "Needs you" || t.state === "Stuck")
        return [{ key: `${e.id}|needs|${t.id}|${t.question?.askedAt ?? ""}`, title: `#${t.number} needs you \xB7 Epic ${hash(e)}`, body: t.question?.text }];
      if (t.state === "Failed") return [{ key: `${e.id}|failed|${t.id}`, title: `#${t.number} failed \xB7 Epic ${hash(e)}`, body: t.error ?? void 0 }];
      return [];
    });
    const done = e.end === "done" ? [{ key: `${e.id}|done`, title: `Epic ${hash(e)} is done`, body: `All ${e.counts.total} tickets are merged.` }] : [];
    return [...lanes, ...done];
  });
}
function notifier(orca2) {
  let seen;
  const run2 = async (epics) => {
    try {
      seen ??= await orca2.storage.get("notified") ?? [];
      const unread = new Set(epics.filter((e) => e.readError || !e.tickets.length).map((e) => e.id));
      const notices = noticesFor(epics.filter((e) => !unread.has(e.id)));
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
  return (epics) => chain = chain.then(() => run2(epics));
}

// src/worker/orca.ts
var isoOf = (s) => s ? new Date(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`).toISOString() : null;
async function orca(cli, args) {
  const out = await cli("orca", [...args, "--json"]);
  if (out?.ok === false) throw new CliError("failed", out.error?.message ?? `orca ${args.join(" ")} failed`);
  return out?.result;
}
var PROBE_MS = 5e3;
var within = (ms, p) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new CliError("failed", "timed out")), ms).unref?.())]);
async function locate(cli, workspaceId, probeMs = PROBE_MS) {
  const selector = workspaceId.startsWith("identity:") ? workspaceId : `id:${workspaceId}`;
  const show = async (environment) => {
    const { worktree } = await orca(cli, ["worktree", "show", "--worktree", selector, ...environment ? ["--environment", environment] : []]);
    return { projectId: worktree?.projectId ?? null, environment };
  };
  try {
    return await show(null);
  } catch (local) {
    const listed = await orca(cli, ["environment", "list"]).catch(() => null);
    const ids = (listed?.environments ?? []).map((e) => e.id);
    return Promise.any(ids.map((id) => within(probeMs, show(id)))).catch(() => {
      throw local;
    });
  }
}
async function readRuns(cli) {
  const { runs } = await orca(cli, ["orchestration", "run-list", "--full"]);
  return runs.map((r) => ({ id: r.id, objective: r.objective ?? "", coordinator: r.coordinator_handle ?? null, createdAt: isoOf(r.created_at) }));
}
async function readTerminals(cli) {
  const { terminals } = await orca(cli, ["terminal", "list"]);
  return Object.fromEntries(terminals.map((t) => [t.handle, t.lastOutputAt ?? 0]));
}
var parseJson = (s) => {
  try {
    return typeof s === "string" ? JSON.parse(s) : s ?? {};
  } catch {
    return {};
  }
};
function asksOf(messages) {
  return messages.flatMap((m) => {
    const p = parseJson(m.payload);
    const at = isoOf(m.created_at);
    if (m.type === "question" && p.dispatchId) return [{ kind: "question", id: m.id, dispatchId: p.dispatchId, text: p.question ?? m.body ?? "", at }];
    if (m.type === "escalation" && p.approval?.approvalId) {
      const s = p.approval.summary ?? {};
      const text = [s.title, s.detail].filter(Boolean).join(" ");
      return [{ kind: "approval", id: m.id, dispatchId: p.dispatchId, approvalId: p.approval.approvalId, open: p.approval.state === "open", text, at }];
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
async function readRun(cli, run2, terminals, cache) {
  const scope = ["--run", run2.id];
  const [t, w, inbox] = await Promise.all([
    orca(cli, ["orchestration", "task-list", ...scope, "--full"]),
    orca(cli, ["orchestration", "worker-list", ...scope]),
    orca(cli, ["orchestration", "inbox", ...scope, "--full"])
  ]);
  const workers = w.workers.map((x) => ({
    dispatchId: x.dispatchId,
    taskId: x.taskId,
    live: x.liveness === "live",
    attention: x.attention ?? [],
    terminal: x.terminal ?? null
  }));
  const keyOf = (x) => x.dispatchId + (x.live ? "" : ":final");
  const dispatches = {};
  for (const x of workers) {
    let d = cache.get(keyOf(x));
    if (!d) {
      const show = await orca(cli, ["orchestration", "worker-show", "--dispatch", x.dispatchId, "--full"]);
      d = dispatchOf(show);
      const status = show?.dispatch?.status;
      if (x.live || status !== "dispatched" && (status !== "failed" || d.failure)) cache.set(keyOf(x), d);
    }
    dispatches[x.dispatchId] = d;
  }
  return {
    run: run2,
    tasks: t.tasks.map((x) => ({ id: x.id, title: x.task_title ?? "", spec: x.spec ?? "", status: x.status, result: x.result ?? null, dispatchId: x.dispatch_id ?? null })),
    workers,
    dispatches,
    asks: asksOf(inbox.messages ?? []),
    terminals
  };
}

// src/worker/status-bar.ts
var sum = (epics, f) => epics.reduce((n, e) => n + f(e), 0);
var needsYou = (e) => e.counts.needsYou + e.counts.stuck;
function tooltipLine(e, several) {
  const needs = needsYou(e);
  const named = several && needs === 1 ? e.tickets.find((t) => t.state === "Needs you" || t.state === "Stuck") : void 0;
  const parts = [
    `${e.counts.activeLanes} of ${e.counts.cap} lanes active`,
    needs && (named ? `#${named.number} needs you` : `${needs} needs you`),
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
function statusBarFor(epics) {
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
  return async (epics) => {
    const item = statusBarFor(epics);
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
var PROBE_MS2 = 5e3;
var DEFAULT_CAP = 3;
var MAX_SESSIONS = 100;
var START_GRACE_MS = 10 * 6e4;
var nextDelay = (current, rateLimited) => rateLimited ? Math.min(current * 2, MAX_POLL_MS) : GITHUB_MS;
var promptFor = (url, { skill: skill2, cap, notes }) => [skill2 && `Load skill ${skill2} first.`, CONTRACT.trim(), `Epic: ${url}`, `Lane cap: ${cap}`, notes?.trim() && `Notes:
${notes.trim()}`].filter(Boolean).join("\n\n");
var message = (e) => e instanceof Error ? e.message : String(e);
function start(orca2, { cli, now, tm = gitHub(cli), isHere = existsSync2 }) {
  const iso = () => new Date(now()).toISOString();
  let stored = {};
  let activity = [];
  let snapshot = {};
  let sessions = {};
  const runs = /* @__PURE__ */ new Map();
  const orcaErrors = /* @__PURE__ */ new Map();
  const trackers = /* @__PURE__ */ new Map();
  const ghErrors = /* @__PURE__ */ new Map();
  let ghDelay = GITHUB_MS;
  let ghNext = 0;
  const dispatchCache = /* @__PURE__ */ new Map();
  const located = /* @__PURE__ */ new Map();
  let environments = [];
  const lostUntil = /* @__PURE__ */ new Map();
  const cliFor = (environment) => environment ? (tool, args, options) => tool === "orca" ? cli(tool, [...args, "--environment", environment], options) : cli(tool, args, { ...options, environment }) : cli;
  const tmFor = (environment) => environment ? gitHub(cliFor(environment)) : tm;
  let model = { epics: [], activity: [] };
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
    activity = await load("activity", activity);
    snapshot = await load("snapshot", snapshot);
    sessions = await load("sessions", sessions);
    environments = await load("environments", environments);
  })();
  const visible = (id) => {
    const { removed, startedAt } = stored[id] ?? {};
    return !removed || !!startedAt || (runs.get(id)?.run.createdAt ?? "") > removed;
  };
  async function readOrca() {
    try {
      await within(2 * PROBE_MS2, locateFocus()).catch(() => {
      });
      const runtimes = [null, ...environments];
      const read = await Promise.all(
        runtimes.map((env) => (env ? within(READ_MS, readRuntime(env)) : readRuntime(env)).then((states) => ({ env, states }), (e) => ({ env, error: e })))
      );
      const newest = /* @__PURE__ */ new Map();
      const keep = (id, state) => {
        if (!newest.has(id) || newest.get(id).run.createdAt < state.run.createdAt) newest.set(id, state);
      };
      for (const r of read) {
        if ("states" in r) {
          for (const [id, state] of r.states) keep(id, state);
          orcaErrors.delete(r.env);
        } else {
          for (const [id, state] of runs) if ((state.environment ?? null) === r.env) keep(id, state);
          orcaErrors.set(r.env, { source: "orca", message: message(r.error) });
        }
      }
      runs.clear();
      for (const [id, state] of newest) if (!(stored[id]?.removed && state.run.createdAt <= stored[id].removed)) runs.set(id, state);
    } catch (e) {
      orcaErrors.set(null, { source: "orca", message: message(e) });
    }
  }
  async function readRuntime(environment) {
    const c = cliFor(environment);
    const [all, terminals] = await Promise.all([readRuns(c), readTerminals(c)]);
    const newest = /* @__PURE__ */ new Map();
    for (const r of all) {
      const id = r.objective.split(/\s+/).map((w) => tm.parse(w)?.id).find(Boolean);
      if (id && (!newest.has(id) || newest.get(id).createdAt < r.createdAt)) newest.set(id, r);
    }
    for (const [id, r] of newest) if (stored[id]?.removed && r.createdAt <= stored[id].removed) newest.delete(id);
    const states = await Promise.all([...newest].map(async ([id, r]) => [id, { ...await readRun(c, r, terminals, dispatchCache), environment }]));
    return new Map(states);
  }
  async function readGitHub(ids, all) {
    const t = now();
    if (!all && t < ghNext) ids = ids.filter((id) => !trackers.has(id) && !ghErrors.has(id));
    if (!ids.length) return;
    let rateLimited = false;
    await Promise.all(
      ids.map(async (id) => {
        try {
          const env = runs.get(id)?.environment ?? stored[id]?.environment;
          trackers.set(id, { epic: await (env ? within(READ_MS, tmFor(env).epic(id)) : tm.epic(id)), at: iso() });
          ghErrors.delete(id);
        } catch (e) {
          rateLimited ||= e instanceof CliError && e.code === "rate_limited";
          ghErrors.set(id, { source: "github", message: message(e) });
        }
      })
    );
    if (all || t >= ghNext || rateLimited) {
      ghDelay = nextDelay(ghDelay, rateLimited);
      ghNext = t + ghDelay;
    }
  }
  async function tick(forceGh) {
    try {
      await loaded;
      await readOrca();
      const ids = [.../* @__PURE__ */ new Set([...runs.keys(), ...Object.keys(stored)])].filter(visible);
      await readGitHub(ids, forceGh);
      const cap = await laneCap();
      const sessionKeys = new Set(Object.keys(sessions));
      const epics = ids.map((id) => {
        const read = trackers.get(id);
        const tracker = read?.epic ?? { id, title: id, url: tm.parse(id)?.url ?? "", kind: tm.kind, tickets: [] };
        return buildEpic({ tracker, run: runs.get(id) ?? null, stored: stored[id], sessions: sessionKeys, now: now(), cap, lastReadAt: read?.at ?? null, readError: ghErrors.get(id) ?? orcaErrors.get(runs.get(id)?.environment ?? null) ?? null });
      });
      epics.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
      const { events, next } = diffActivity(snapshot, epics.filter((e) => trackers.has(e.id)), iso());
      for (const id of Object.keys(next)) if (!visible(id)) delete next[id];
      if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
        snapshot = next;
        await save("snapshot", snapshot);
      }
      if (events.length) {
        activity = appendActivity(activity, events);
        await save("activity", activity);
      }
      const shown = new Set(ids);
      model = { epics, activity: activity.filter((a) => shown.has(a.epicId) && a.at > (stored[a.epicId]?.removed ?? "")) };
      const json = JSON.stringify(model);
      if (json !== posted && !stopped) {
        posted = json;
        orca2.panels.post("epics.changed", model);
      }
      if (!stopped) void Promise.all([showStatusBar(model.epics), notify(model.epics)]);
    } catch (e) {
      orca2.log(`refresh: ${message(e)}`);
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
    for (const epic of model.epics) {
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
    const row = workspaces.find((w) => w.id === ctx.workspaceId) ?? workspaces.find((w) => w.branch === ctx.branch && w.name === ctx.displayName);
    return { workspaceId: ctx.workspaceId, path: row?.path ?? ctx.workspaceId.split("::")[1] ?? null, hostId: row?.hostId };
  };
  const onThisComputer = (ws) => (!ws.hostId || ws.hostId === "local") && !!ws.path && isHere(ws.path);
  const repoHere = async (ws) => {
    if (!onThisComputer(ws)) {
      const { projectId } = await where(ws.workspaceId).catch((e) => {
        throw e instanceof CliError && e.code === "not_found" ? new CliError("failed", e.message) : e;
      });
      return projectId ? tm.repoOfProject(projectId) : null;
    }
    return ws.path ? tm.repoOf(ws.path) : null;
  };
  const where = async (workspaceId) => {
    await loaded;
    const found = located.get(workspaceId) ?? await locate(cli, workspaceId);
    located.set(workspaceId, found);
    lostUntil.delete(workspaceId);
    if (found.environment && !environments.includes(found.environment)) {
      environments = [...environments, found.environment];
      await save("environments", environments);
    }
    return found;
  };
  async function locateFocus() {
    const ws = await focused().catch(() => null);
    if (!ws || onThisComputer(ws) || located.has(ws.workspaceId) || now() < (lostUntil.get(ws.workspaceId) ?? 0)) return;
    lostUntil.set(ws.workspaceId, now() + POLL_MS);
    await where(ws.workspaceId).catch(() => {
    });
  }
  orca2.panels.handle("epics.open", async () => {
    try {
      const ws = await focused();
      if (!ws) return { error: "no_workspace", reason: "No workspace is focused." };
      const repo = await repoHere(ws);
      if (!repo) return { error: "no_workspace", reason: "The focused workspace is not a GitHub repo." };
      const env = onThisComputer(ws) ? null : located.get(ws.workspaceId)?.environment ?? null;
      return { epics: await tmFor(env).openEpics(repo), running: model.epics.filter(isRunning).map((e) => e.id), repo };
    } catch (e) {
      return { error: e instanceof CliError ? e.code : "failed", reason: message(e) };
    }
  });
  const starting = /* @__PURE__ */ new Set();
  orca2.panels.handle("epic.start", async ({ epicId, notes }) => {
    const parsed = tm.parse(epicId);
    if (!parsed) return { error: "invalid_epic", reason: `Not an epic link or id: ${epicId}` };
    if (starting.has(parsed.id)) return { error: "already_running", reason: `${parsed.id} is starting.` };
    starting.add(parsed.id);
    try {
      return await startEpic(parsed, notes);
    } finally {
      starting.delete(parsed.id);
    }
  });
  async function startEpic(parsed, notes) {
    let ws = null;
    try {
      ws = await focused();
    } catch {
    }
    if (!ws) return { error: "no_workspace", reason: "Open a workspace of the epic\u2019s repo first." };
    let env = null;
    if (!onThisComputer(ws)) {
      try {
        env = (await where(ws.workspaceId)).environment;
      } catch (e) {
        return { error: "no_workspace", reason: message(e) };
      }
    }
    let epic;
    try {
      epic = await tmFor(env).epic(parsed.id);
    } catch (e) {
      return { error: e instanceof CliError && e.code === "rate_limited" ? "rate_limited" : "invalid_epic", reason: message(e) };
    }
    if (!epic.tickets.length) return { error: "invalid_epic", reason: `${parsed.id} has no sub-issues.` };
    if (model.epics.some((e) => e.id === parsed.id && isRunning(e))) return { error: "already_running", reason: `${parsed.id} already has an orchestrator.` };
    const mine = stored[parsed.id];
    const run2 = runs.get(parsed.id);
    if (mine?.startedAt && now() - Date.parse(mine.startedAt) < START_GRACE_MS && !(run2 && run2.run.createdAt >= mine.startedAt))
      return { error: "already_running", reason: `${parsed.id} was started a moment ago.` };
    const repo = parsed.id.slice(0, parsed.id.lastIndexOf("#"));
    let here = null;
    try {
      here = await repoHere(ws);
    } catch (e) {
      if (e instanceof CliError && e.code !== "failed") return { error: e.code, reason: message(e) };
      if (!onThisComputer(ws)) return { error: "no_workspace", reason: message(e) };
    }
    if (here?.toLowerCase() !== repo.toLowerCase()) return { error: "no_workspace", reason: `The focused workspace is ${here ?? "not a GitHub repo"}. Open a workspace of ${repo} first.` };
    const { workspaceId } = ws;
    const skill2 = await orchestratorSkill();
    const at = iso();
    try {
      const prompt = promptFor(epic.url, { skill: skill2, cap: await laneCap(), notes });
      await orca2.host.call("agent.launch", { workspaceId, agent: "claude", prompt });
    } catch (e) {
      return { error: "launch_failed", reason: message(e) };
    }
    trackers.set(parsed.id, { epic, at: iso() });
    ghErrors.delete(parsed.id);
    stored[parsed.id] = { startedAt: at, startedBy: "start-epic", ...mine?.removed ? { removed: mine.removed } : {}, ...env ? { environment: env } : {} };
    await save("epics", stored);
    await refresh();
    return { started: true };
  }
  orca2.panels.handle("epic.remove", async ({ epicId: given }) => {
    const epicId = tm.parse(given)?.id ?? given;
    stored[epicId] = { removed: iso() };
    delete snapshot[epicId];
    await save("epics", stored);
    await save("snapshot", snapshot);
    await refresh();
    return { removed: true };
  });
  orca2.panels.handle("reply.send", async ({ ticketId, text }) => {
    if (!text?.trim()) return { sent: false, reason: "The reply is empty." };
    const found = ticketOf(ticketId);
    if (!found?.run || !found.ticket.question?.replySupported) return { sent: false, reason: "This ticket has no question to answer." };
    const { run: run2, ticket } = found;
    const worker = laneOf(run2, ticket.number).worker;
    const ask = worker ? currentAsks(run2, worker).find((a) => a.kind === "question") : void 0;
    if (!ask || !run2.run.coordinator) return { sent: false, reason: "This ticket has no question to answer." };
    try {
      await orca(cliFor(run2.environment), ["orchestration", "reply", "--id", ask.id, "--body", text, "--from", run2.run.coordinator]);
    } catch (e) {
      return { sent: false, reason: message(e) };
    }
    void refresh();
    return { sent: true };
  });
  orca2.panels.handle("session.open", async ({ kind, ticketId, epicId }) => {
    const found = kind === "lane" && ticketId ? ticketOf(ticketId) : null;
    const lane = found?.run ? laneOf(found.run, found.ticket.number).worker : null;
    const handleRun = kind === "lane" ? found?.run : epicId ? runs.get(tm.parse(epicId)?.id ?? epicId) : null;
    const handle = kind === "lane" ? lane?.terminal : handleRun?.run.coordinator;
    let reason = kind === "lane" ? "This ticket has no lane session." : "This epic has no orchestrator session.";
    if (handle) {
      try {
        await orca(cliFor(handleRun?.environment), ["terminal", "switch", "--terminal", handle]);
        return { opened: true };
      } catch (e) {
        reason = message(e);
      }
    }
    const paneKey = lane && found?.run?.dispatches[lane.dispatchId]?.paneKey;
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
import { existsSync as existsSync3, lstatSync, mkdirSync, readdirSync, readFileSync as readFileSync2, realpathSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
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
    lstatSync(path);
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
      const foreign = current === null ? stored == null && existsSync3(dir) && readdirSync(dir).some((f) => f !== "SKILL.md.tmp" && !f.startsWith(".")) : sha(current) !== stored;
      if (foreign) {
        host.log(`run-epic skill: ${dir} is not the copy this plugin wrote, so it stays as it is`);
        return;
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${file}.tmp`, text);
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
        if (lstatSync(link).isSymbolicLink() && realpathSync(link) === real) unlinkSync(link);
      } catch {
      }
    }
    unlinkSync(file);
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch (e) {
    host.log(`run-epic skill: ${message2(e)}`);
  }
}

// src/worker.ts
var app;
var skill;
function activate(orca2) {
  app = start(orca2, { cli: nodeCli, now: Date.now });
  if (!process.env.ORCA_PLUGIN_CHECK_PANELS) skill = { installing: syncSkill(orca2).catch(() => {
  }), log: (m) => orca2.log(m) };
}
async function deactivate() {
  app?.stop();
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
