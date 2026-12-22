// src/panel.check.ts
import { defineCheck } from "orca/testing";

// src/model/count.ts
function countEpic(tickets2, cap) {
  const n = (s) => tickets2.filter((t) => t.state === s).length;
  return {
    merged: n("Merged"),
    // A canceled ticket is no longer work: out of the total, so the rest merged ends the epic.
    total: tickets2.length - n("Canceled"),
    mergeReady: n("Merge-ready"),
    needsYou: n("Needs you"),
    stuck: n("Stuck"),
    failed: n("Failed"),
    activeLanes: tickets2.filter((t) => t.holdsLane).length,
    cap
  };
}

// src/scenarios/shell-fixtures.ts
var T0 = Date.now();
var minsAgo = (m) => new Date(T0 - m * 6e4).toISOString();
function ticket(epicNumber, number, title, state, extra = {}) {
  const live = ["Running", "Needs you", "PR open", "In review", "Merge-ready"].includes(state);
  return {
    id: `wedgey/orca-plugins#${number}`,
    number,
    title,
    url: `https://github.com/wedgey/orca-plugins/issues/${number}`,
    state,
    profile: live ? { agent: "claude", model: "sonnet", effort: "medium" } : null,
    planned: false,
    retry: { count: 0, max: 1, firstProfile: null, firstError: null },
    prs: [],
    verdict: null,
    blockers: [],
    branch: null,
    startedAt: live ? minsAgo(30) : null,
    lastActivityAt: live ? minsAgo(2) : null,
    error: null,
    hasSession: live,
    holdsLane: live,
    question: null,
    agent: null,
    ...extra
  };
}
function epic(number, title, tickets2, extra = {}) {
  return {
    id: `wedgey/orca-plugins#${number}`,
    title,
    url: `https://github.com/wedgey/orca-plugins/issues/${number}`,
    source: { kind: "github" },
    counts: countEpic(tickets2, 3),
    startedAt: minsAgo(120),
    startedBy: "start-epic",
    hasOrchestrator: true,
    end: "running",
    mergeReadyPrs: [],
    failed: null,
    lastReadAt: minsAgo(1),
    readError: null,
    tickets: tickets2,
    ...extra
  };
}
var asks = (text, m) => ({ text, askedAt: minsAgo(m), replySupported: true });
var epicA = () => epic(1103, "Order history: list and detail", [
  ticket(1103, 1104, "Order list page", "Merged"),
  ticket(1103, 1105, "Order details", "In review", { prs: [{ number: 31, url: "https://github.com/wedgey/orca-plugins/pull/31", state: "Open", checks: { done: 3, total: 3, failing: 0, running: false }, review: null }], verdict: { state: "changes requested", findings: 2 } }),
  ticket(1103, 1107, "Empty and error states", "Needs you", { question: asks("Should an empty history show the Start epic button, or only a short line saying there is nothing yet?", 6) }),
  ticket(1103, 1109, "Copy and message keys", "Queued"),
  ticket(1103, 1112, "Seed data for e2e", "Failed", { error: "check failed twice", retry: { count: 1, max: 1, firstProfile: null, firstError: "check failed" } })
]);
var epicB = () => epic(1140, "Cart undo changes", [
  ticket(1140, 1141, "Invoice list", "Running"),
  ticket(1140, 1142, "Payment methods", "Blocked", { blockers: ["wedgey/orca-plugins#1141"] }),
  ticket(1140, 1143, "Receipts", "Queued")
], { startedAt: minsAgo(40) });
var loadingEpic = () => epic(1103, "wedgey/orca-plugins#1103", [], { lastReadAt: null, counts: countEpic([], 3) });
var act = (type, epicId, ticketId, m, detail) => ({ type, epicId, ticketId, at: minsAgo(m), ...detail && { detail } });
var id = (n) => `wedgey/orca-plugins#${n}`;
var activity = () => [
  act("Needs you", id(1103), id(1107), 6),
  act("Reviewer verdict", id(1103), id(1105), 14, { verdict: { state: "changes requested", findings: 2 } }),
  act("PR opened", id(1103), id(1105), 25, { pr: { number: 31, url: "https://github.com/wedgey/orca-plugins/pull/31" } }),
  act("Merged", id(1103), id(1104), 61, { pr: { number: 30, url: "https://github.com/wedgey/orca-plugins/pull/30" } }),
  act("Failed after retry", id(1103), id(1112), 90, { retry: { count: 1, max: 1 } }),
  act("Lane started", id(1103), id(1105), 118),
  act("Epic started", id(1103), null, 120)
];
var modelOf = (epics) => ({ epics, runs: [], workspaces: [], lanes: { inUse: epics.reduce((n, e) => n + e.counts.activeLanes, 0), cap: 3 }, activity: activity() });
var twoEpics = () => modelOf([epicB(), epicA()]);
var oneEpic = () => modelOf([epicA()]);
var linkedEpic = () => modelOf([
  epic(
    1160,
    "Saved carts",
    [
      ticket(1160, 1161, "Cart storage", "Merged"),
      ticket(1160, 1162, "Restore cart on sign-in", "PR open", {
        profile: null,
        hasSession: false,
        holdsLane: false,
        startedAt: null,
        lastActivityAt: null,
        prs: [{ number: 44, url: "https://github.com/wedgey/orca-plugins/pull/44", state: "Open", checks: { done: 2, total: 3, failing: 0, running: true }, review: null }]
      }),
      ticket(1160, 1163, "Cart badge count", "Queued"),
      ticket(1160, 1164, "Expired cart notice", "Queued")
    ],
    { startedAt: null, startedBy: null, hasOrchestrator: false }
  )
]);

// src/scenarios/status-bar.ts
var TITLES = {
  1103: "Order history: list and detail",
  1104: "Order list page",
  1105: "Order details",
  1106: "Order totals chart",
  1107: "Empty and error states",
  1108: "Returns editor",
  1109: "Copy and message keys",
  1110: "Reorder from history",
  1111: "Export to CSV",
  1112: "Seed data for e2e",
  1140: "Cart undo changes",
  1141: "Invoice list",
  1142: "Payment methods",
  1143: "Receipts"
};
var titleOf = (n) => TITLES[n] ?? `Ticket ${n}`;
function epicWith(number, total, merged2, states = [], extra = {}) {
  const base = number;
  const all2 = [...states, ...Array(merged2).fill("Merged")];
  while (all2.length < total) all2.push("Queued");
  const tickets2 = all2.map(
    (s, i) => ticket(number, base + i + 1, titleOf(base + i + 1), s, s === "Needs you" ? { question: { text: "Which way?", askedAt: "2026-12-06T10:00:00Z", replySupported: true } } : s === "Failed" ? { error: "check failed twice" } : {})
  );
  return epic(number, TITLES[number] ?? `Epic ${number}`, tickets2, { counts: countEpic(tickets2, 3), ...extra });
}
var one = (e) => ({ epics: [e], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] });
var two = (a, b) => ({ epics: [a, b], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] });
var serve = (m) => ({ requests: { "epics.get": m } });
var statusBar = {
  "status-single-accent": serve(one(epicWith(1103, 9, 1, ["Running"]))),
  "status-single-needs-you": serve(one(epicWith(1103, 9, 1, ["Needs you"]))),
  "status-single-failed": serve(one(epicWith(1103, 9, 1, ["Failed"]))),
  "status-single-merge-ready": serve(one(epicWith(1103, 9, 7, ["Merge-ready"]))),
  "status-single-done": serve(one(epicWith(1103, 9, 9, [], { end: "done" }))),
  "status-two-needs-you": serve(two(epicWith(1103, 9, 1, ["Needs you"]), epicWith(1140, 3, 0, ["Running"]))),
  "status-two-failed": serve(two(epicWith(1103, 9, 1, ["Failed"]), epicWith(1140, 3, 0, ["Running"]))),
  "status-two-accent": serve(two(epicWith(1103, 9, 1, ["Running"]), epicWith(1140, 3, 1, ["Running"]))),
  "status-two-done": serve(two(epicWith(1103, 9, 9, [], { end: "done" }), epicWith(1140, 3, 3, [], { end: "done" }))),
  "status-no-epic": serve({ epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }),
  "notification-needs-you": serve(one(epicWith(1103, 9, 1, ["Needs you"]))),
  "notification-failed": serve(one(epicWith(1103, 9, 1, ["Failed"]))),
  "notification-epic-done": serve(one(epicWith(1103, 9, 9, [], { end: "done" })))
};

// src/scenarios/epic-end.ts
var id2 = (n) => `wedgey/orca-plugins#${n}`;
var pr = (n) => `https://github.com/wedgey/orca-plugins/pull/${n}`;
var serve2 = (...epics) => ({ requests: { "epics.get": { epics, runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } } });
var open = (epicId) => ({ plugin: { "open-epics": { [epicId]: true } } });
var patch = (e, number, extra) => ({ ...e, tickets: e.tickets.map((t) => t.number === number ? { ...t, ...extra } : t) });
var allMerged = () => epicWith(1103, 9, 9, [], { end: "done" });
var mergeReady = () => epicWith(1103, 9, 7, ["Merge-ready", "Merge-ready"], {
  end: "merge-ready",
  mergeReadyPrs: [{ number: 1119, url: pr(1119), ticketId: id2(1104) }, { number: 1116, url: pr(1116), ticketId: id2(1105) }]
});
var endedFailed = () => patch(epicWith(1103, 9, 0, [...Array(8).fill("Merged"), "Failed"], { end: "failed", failed: { ticketId: id2(1112) } }), 1112, {
  hasSession: true,
  prs: [{ number: 1117, url: pr(1117), state: "Open", checks: { done: 3, total: 3, failing: 1, running: false }, review: null }]
});
var doneB = () => epic(1140, "Cart undo changes", [1141, 1142, 1143].map((n) => ticket(1140, n, titleOf(n), "Merged")), { end: "done" });
var endedB = () => epic(1140, "Cart undo changes", [ticket(1140, 1141, "Invoice list", "Merged"), ticket(1140, 1142, "Payment methods", "Merged"), ticket(1140, 1143, "Receipts", "Failed", { error: "check failed twice" })], { end: "failed", failed: { ticketId: id2(1143) } });
var readError = () => ({ ...epicA(), readError: { source: "github", message: "HTTP 502" }, lastReadAt: new Date(Date.now() - 4 * 6e4).toISOString() });
var epicEnd = {
  "end-all-merged": serve2(allMerged()),
  "end-merge-ready": serve2(mergeReady()),
  "end-failed": serve2(endedFailed()),
  "end-folded-done": serve2(epicA(), doneB()),
  "end-done-open": { ...serve2(epicA(), doneB()), persisted: open(id2(1140)) },
  "end-stopped": serve2(epicWith(1103, 9, 4, [], { end: "stopped" })),
  "end-ended-folded": serve2(epicA(), endedB()),
  "read-error": serve2(readError())
};

// src/scenarios/empty.ts
var empty = { empty: {}, "empty-activity": { requests: { "epics.get": { epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } } } };

// src/scenarios/jira.ts
var site = "https://example.atlassian.net/browse";
var ago = (m) => new Date(Date.now() - m * 6e4).toISOString();
var jira = (n, title, state, status, extra = {}) => ticket(40, n, title, state, { id: `SHOP-${n}`, url: `${site}/SHOP-${n}`, status, ...extra });
var tickets = [
  jira(41, "Coupon field", "In review", "In Progress", {
    branch: "feat/41-coupon-field",
    subtasks: [
      { id: "SHOP-51", title: "Validate the code", url: `${site}/SHOP-51`, state: "Done", status: "Done", pr: null },
      { id: "SHOP-52", title: "Show the discount", url: `${site}/SHOP-52`, state: "Doing", status: "In Progress", pr: null }
    ],
    verdict: { state: "changes requested", findings: 2 },
    prs: [{ number: 71, url: "https://github.com/acme/shop/pull/71", state: "Open", checks: { done: 2, total: 3, failing: 0, running: true }, review: null }]
  }),
  jira(42, "Tax line", "Queued", "To Do"),
  jira(44, "Gift wrap option", "Canceled", "Closed - Canceled"),
  jira(43, "Receipt email", "Merged", "Done", { prs: [{ number: 66, url: "https://github.com/acme/shop/pull/66", state: "Merged", checks: { done: 4, total: 4, failing: 0, running: false }, review: "Approved" }] })
];
var act2 = (type, ticketId, m, detail) => ({ type, epicId: "SHOP-40", ticketId, at: ago(m), ...detail && { detail } });
var model = () => ({
  epics: [epic(40, "Checkout rework", tickets, { id: "SHOP-40", url: `${site}/SHOP-40`, source: { kind: "jira" }, counts: countEpic(tickets, 3) })],
  runs: [],
  workspaces: [],
  lanes: { inUse: 1, cap: 3 },
  activity: [
    act2("PR opened", "SHOP-41", 12, { pr: { number: 71, url: "https://github.com/acme/shop/pull/71" } }),
    act2("Canceled", "SHOP-44", 30),
    act2("Merged", "SHOP-43", 50, { pr: { number: 66, url: "https://github.com/acme/shop/pull/66" } }),
    act2("Epic started", null, 120)
  ]
});
var serve3 = (plugin = {}, m = model()) => ({ requests: { "epics.get": m }, persisted: { plugin } });
var patched = (extra) => {
  const m = model();
  m.epics[0] = { ...m.epics[0], ...extra };
  return m;
};
var open2 = { "open-tickets": { "SHOP-41": true } };
var jiraEpic = {
  "jira-epic-350": serve3(open2),
  "jira-epic-220": serve3(open2),
  "jira-lanes": serve3({ tab: "lanes" }),
  "jira-activity": serve3({ tab: "activity" }),
  // First read not back yet: "Loading SHOP-40 from Jira…".
  "jira-loading": serve3({}, patched({ title: "SHOP-40", tickets: [], lastReadAt: null, counts: countEpic([], 3) })),
  "jira-read-error": serve3(open2, patched({ readError: { source: "jira", message: "Jira is not connected" } }))
};

// src/scenarios/ticket-row.ts
var mins = (m) => new Date(Date.now() - m * 6e4).toISOString();
var profile = (model3, effort) => ({ agent: "claude", model: `${model3} 5.5`, effort });
var sonnet = profile("sonnet", "medium");
var opus = profile("opus", "high");
var haiku = profile("haiku", "low");
var ok = (n) => ({ done: n, total: n, failing: 0, running: false });
var pr2 = (number, state, checks, review = null) => ({ number, url: `https://github.com/wedgey/orca-plugins/pull/${number}`, state, checks, review });
var idOf = (n) => `wedgey/orca-plugins#${n}`;
var row = (n, title, state, extra) => ticket(1103, n, title, state, { profile: opus, ...extra });
var rows = {
  queued: row(1109, "Copy and message keys", "Queued", { profile: haiku, planned: true }),
  blocked: row(1108, "Returns editor", "Blocked", { profile: null, blockers: [idOf(1105), idOf(1106)] }),
  running: row(1106, "Order totals chart", "Running", { startedAt: mins(18), lastActivityAt: mins(1), branch: "wedgey/1106-order-totals" }),
  "retry-running": row(1112, "Seed data for e2e", "Running", { startedAt: mins(0), lastActivityAt: mins(0), branch: "wedgey/1112-seed-data", retry: { count: 1, max: 1, firstProfile: sonnet, firstError: "Seed script times out after 120 s on the CI runner." } }),
  "needs-you": row(1107, "Empty and error states", "Needs you", { profile: sonnet, question: { text: "Which empty state?", askedAt: mins(6), replySupported: true } }),
  "pr-open": row(1114, "Route and nav entry", "PR open", { profile: haiku, prs: [pr2(1115, "Open", { done: 0, total: 8, failing: 0, running: true })] }),
  "in-review-two-prs": row(1105, "Order details", "In review", { profile: sonnet, branch: "wedgey/1105-order-detail", verdict: { state: "changes requested", findings: 2 }, prs: [pr2(1118, "Merged", ok(6), "Approved"), pr2(1116, "Open", ok(12), "Changes requested")] }),
  "checks-failing": row(1105, "Order details", "PR open", { profile: sonnet, branch: "wedgey/1105-order-detail", prs: [pr2(1116, "Open", { done: 9, total: 12, failing: 1, running: true })] }),
  "review-required": row(1114, "Route and nav entry", "In review", { profile: haiku, verdict: { state: "reviewing", findings: null }, prs: [pr2(1115, "Open", ok(8), "Review required")] }),
  "merge-ready": row(1114, "Route and nav entry", "Merge-ready", { profile: haiku, verdict: { state: "approved", findings: null }, prs: [pr2(1115, "Open", ok(8), "Approved")] }),
  subtasks: row(1106, "Order totals chart", "Running", {
    startedAt: mins(18),
    lastActivityAt: mins(1),
    subtasks: [
      { id: idOf(1121), title: "Query the totals", url: "https://github.com/wedgey/orca-plugins/issues/1121", state: "Done", pr: null },
      { id: idOf(1122), title: "Draw the chart", url: "https://github.com/wedgey/orca-plugins/issues/1122", state: "Doing", pr: pr2(1130, "Draft", ok(3)) },
      { id: idOf(1123), title: "Empty state", url: "https://github.com/wedgey/orca-plugins/issues/1123", state: "To do", pr: null },
      { id: idOf(1124), title: "Export to CSV", url: "https://github.com/wedgey/orca-plugins/issues/1124", state: "Canceled", pr: null }
    ]
  }),
  merged: row(1104, "Order list page", "Merged", { profile: sonnet, lastActivityAt: mins(41), prs: [pr2(1119, "Merged", ok(14), "Approved")] }),
  failed: row(1112, "Seed data for e2e", "Failed", { hasSession: true, branch: "wedgey/1112-seed-data", error: "Seed script times out after 120 s on the CI runner.", retry: { count: 1, max: 1, firstProfile: sonnet, firstError: null }, prs: [pr2(1117, "Draft", { done: 3, total: 5, failing: 2, running: false })] }),
  stuck: row(1106, "Order totals chart", "Stuck", { hasSession: true, startedAt: mins(52), lastActivityAt: mins(34), branch: "wedgey/1106-order-totals" })
};
var EPIC_SIZE = 9;
var unseen = (n) => Array.from({ length: Math.max(0, EPIC_SIZE - n) }, () => ({ state: "Queued", holdsLane: false }));
var epicWith2 = (tickets2) => epic(1103, "Order history: list and detail", tickets2, { counts: countEpic([...tickets2, ...unseen(tickets2.length)], 3) });
var serve4 = (tickets2, open5) => ({
  requests: { "epics.get": { epics: [epicWith2(tickets2)], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } },
  persisted: { plugin: { "open-tickets": Object.fromEntries(tickets2.map((t) => [t.id, open5])) } }
});
var endToEnd = row(1113, "End-to-end spec", "Blocked", { profile: null, blockers: [idOf(1107), idOf(1108)] });
var strip = [rows.merged, rows["in-review-two-prs"], rows.running, rows["needs-you"], rows.blocked, rows.queued, rows.failed, endToEnd, { ...rows["merge-ready"], holdsLane: false }];
var ticketRow = {
  ...Object.fromEntries(Object.entries(rows).flatMap(([name, t]) => [[`row-${name}`, serve4([t], true)], [`row-${name}-folded`, serve4([t], false)]])),
  "row-running-details": { ...serve4([rows.running], true), persisted: { plugin: { "open-tickets": { [rows.running.id]: true }, "open-details": { [rows.running.id]: true } } } },
  "row-failed-220": serve4([rows.failed], true),
  "row-folded-350": serve4(strip, false),
  "row-folded-220": serve4(strip, false)
};

// src/scenarios/reply.ts
var mins2 = (m) => new Date(Date.now() - m * 6e4).toISOString();
var QUESTION = "The spec shows two empty states for a user with no orders. Use the catalog's existing empty state, or draw a new one with a 'Browse products' button?";
var TEXT = "Use the catalog's existing empty state.";
var asking = (extra = {}) => ticket(1103, 1107, "Empty and error states", "Needs you", { question: { text: QUESTION, askedAt: mins2(6), replySupported: true, ...extra } });
var open3 = (t, replies = {}) => ({
  persisted: { plugin: { "open-tickets": { [t.id]: true }, replies } }
});
var rec = (t, status, text) => ({
  [t.id]: { status, text, at: Date.now(), askedAt: t.question?.askedAt ?? "" }
});
var serve5 = (t, status, text = "") => ({
  requests: { "epics.get": { epics: [epicWith2([t])], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } },
  ...open3(t, status ? rec(t, status, text) : {})
});
var sentTicket = () => {
  const t = asking();
  return { ...t, state: "Running", question: null, branch: "wedgey/1107-empty-states" };
};
var other = () => {
  const mine = asking();
  const theirs = ticket(1140, 1146, "Undo history list", "Needs you", { question: { text: "Show the undo history newest first, or oldest first?", askedAt: mins2(2), replySupported: true } });
  const failed = ticket(1103, 1112, "Seed data for e2e", "Failed", { error: "check failed twice" });
  const a = epic(1103, "Order history: list and detail", [mine, failed], { counts: countEpic([mine, failed], 3) });
  const b = epic(1140, "Cart undo changes", [theirs], { startedAt: epicB().startedAt, counts: countEpic([theirs], 3) });
  return {
    requests: { "epics.get": { epics: [b, a], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } },
    persisted: { plugin: { "open-epics": { [a.id]: true, [b.id]: true }, "open-tickets": { [theirs.id]: true } } }
  };
};
var reply = {
  "reply-rest": serve5(asking()),
  "reply-sending": serve5(asking(), "sending", TEXT),
  "reply-not-sent": serve5(asking(), "failed", TEXT),
  "reply-sent": serve5(sentTicket(), "sent", TEXT),
  "reply-empty": serve5(asking(), "empty", ""),
  "reply-fallback": serve5(asking({ replySupported: false })),
  "reply-other-epic": other()
};

// src/scenarios/run-fixtures.ts
var T02 = Date.now();
var minsAgo2 = (m) => new Date(T02 - m * 6e4).toISOString();
var repo = "wedgey/storefront";
var step = (title, state, extra = {}) => ({
  id: `task_${title.toLowerCase().replace(/\W+/g, "_")}`,
  title,
  state,
  startedAt: null,
  waitsFor: [],
  error: null,
  ...extra
});
var pr3 = (number, state, checks = {}, review = null) => ({
  number,
  url: `https://github.com/${repo}/pull/${number}`,
  state,
  checks: { done: 0, total: 0, failing: 0, running: true, ...checks },
  review
});
var issueSteps = () => [
  step("Reproduce the rounding bug", "Done"),
  step("Write a failing test", "Done"),
  step("Fix rounding in cart totals", "Doing", { startedAt: minsAgo2(4) }),
  step("Mark the PR ready for review", "To do"),
  step("Get a fresh review", "Blocked", { waitsFor: ["Mark the PR ready for review"] })
];
var issueRun = (extra = {}) => ({
  id: `${repo}#1171`,
  kind: "issue",
  number: 1171,
  title: "Coupon total rounds down at checkout",
  url: `https://github.com/${repo}/issues/1171`,
  state: "PR open",
  steps: issueSteps(),
  prs: [pr3(1176, "Draft")],
  question: null,
  lanes: [],
  profile: { agent: "claude", model: "opus 5.5", effort: "high" },
  workspace: "storefront \xB7 wedgey/1171-coupon-rounding",
  startedAt: minsAgo2(22),
  startedBy: "start",
  lastActivityAt: minsAgo2(1),
  lastReadAt: minsAgo2(0),
  readError: null,
  hasSession: true,
  error: null,
  ...extra
});
var taskSteps = () => [step("Read the current README", "Done"), step("Write the new section", "Doing", { startedAt: minsAgo2(4) }), step("Open the PR", "To do")];
var taskRun = (extra = {}) => ({
  id: "task:run_readme",
  kind: "task",
  number: null,
  title: "Update the README for release 0.3.5",
  url: null,
  state: "Running",
  steps: taskSteps(),
  prs: [],
  question: null,
  lanes: [],
  profile: { agent: "claude", model: "sonnet 5.5", effort: "medium" },
  workspace: "storefront \xB7 main",
  startedAt: minsAgo2(6),
  startedBy: "start",
  lastActivityAt: minsAgo2(1),
  lastReadAt: null,
  readError: null,
  hasSession: true,
  error: null,
  ...extra
});
var done = (s) => ({ ...s, state: "Done", waitsFor: [], startedAt: null });
var merged = () => issueRun({ state: "Merged", steps: issueSteps().map(done), prs: [pr3(1176, "Merged", { done: 12, total: 12, running: false }, "Approved")], lastActivityAt: minsAgo2(12), hasSession: false });
var mergeReady2 = () => issueRun({ state: "Merge-ready", steps: issueSteps().map(done), prs: [pr3(1176, "Open", { done: 12, total: 12, running: false }, "Approved")] });
var checksFailing = () => issueRun({ prs: [pr3(1176, "Draft", { done: 10, total: 12, failing: 2, running: false })] });
var noSteps = () => issueRun({ id: `${repo}#1172`, number: 1172, title: "Footer links open in the same tab", url: `https://github.com/${repo}/issues/1172`, state: "Running", steps: [], prs: [], startedBy: "prompt" });
var loadingRun = () => issueRun({ state: "Running", steps: [], prs: [], hasSession: false, profile: null, workspace: null, lastActivityAt: null });
var issueNeedsYou = () => issueRun({ state: "Needs you", question: { text: "Round the coupon total half up, or half even?", askedAt: minsAgo2(2), replySupported: true } });
var stuck = () => issueRun({ state: "Stuck", lastActivityAt: minsAgo2(34), steps: issueSteps().map((s) => s.state === "Doing" ? { ...s, startedAt: minsAgo2(34) } : s) });
var staleRead = () => issueRun({ lastReadAt: minsAgo2(4), readError: { source: "github", message: "gh: could not reach github.com" } });
var taskNeedsYou = () => taskRun({ state: "Needs you", question: { text: "Keep the 0.3.4 section, or replace it?", askedAt: minsAgo2(2), replySupported: false } });
var taskFailed = () => taskRun({
  state: "Failed",
  steps: [step("Read the current README", "Done"), step("Write the new section", "Done"), step("Run the e2e spec", "Failed", { error: "Spec times out after 120 s." }), step("Open the PR", "To do")],
  lastActivityAt: minsAgo2(2),
  error: "Run the e2e spec failed: Spec times out after 120 s."
});
var taskStopped = () => taskRun({ state: "Stopped", steps: [step("Read the current README", "Done"), step("Write the new section", "To do"), step("Open the PR", "To do")], lastActivityAt: minsAgo2(2) });
var canceledRun = () => issueRun({ state: "Canceled", prs: [], lastActivityAt: minsAgo2(5), hasSession: false });
var taskDone = () => taskRun({ state: "Done", steps: [step("Read the current README", "Done"), step("Write the new section", "Done")], lastActivityAt: minsAgo2(2), hasSession: false });
var taskDoneWithPr = () => taskRun({ state: "Merged", steps: taskSteps().map(done), prs: [pr3(1180, "Merged", { done: 4, total: 4, running: false })], lastActivityAt: minsAgo2(6), hasSession: false });
var taskOther = () => taskRun({ id: "task:run_footer", title: "Tidy the footer styles", startedAt: minsAgo2(3) });
var lane = (id4, title, state, extra = {}) => ({
  id: id4,
  title,
  state,
  profile: { agent: "claude", model: "opus 5.5", effort: "high" },
  prs: [],
  lastActivityAt: minsAgo2(1),
  hasSession: true,
  holdsLane: true,
  question: null,
  ...extra
});
var splitRun = () => issueRun({ state: "Running", prs: [], lanes: [lane("task_api", "API change", "Running"), lane("task_ui", "UI change", "PR open", { prs: [pr3(1177, "Open")] })] });
var ev = (type, runId, m, extra = {}) => ({ type, runId, at: minsAgo2(m), ...extra });
var runActivity = () => [
  ev("Step started", `${repo}#1171`, 4, { step: "Fix rounding in cart totals" }),
  ev("Step started", "task:run_readme", 4, { step: "Write the new section" }),
  ev("Step done", "task:run_readme", 5, { step: "Read the current README" }),
  ev("Split into lanes", `${repo}#1171`, 9, { lanes: 2 }),
  ev("Step done", `${repo}#1171`, 12, { step: "Write a failing test" })
];

// src/scenarios/run-card.ts
var model2 = (runs, epics = [], extra = {}) => ({ epics, runs, workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [], ...extra });
var serve6 = (m, plugin = {}) => ({ requests: { "epics.get": m }, persisted: { plugin } });
var steps = (r) => ({ "open-steps": { [r.id]: true } });
var quiet = (e) => ({ ...e, counts: { ...e.counts, needsYou: 0, failed: 0 }, tickets: e.tickets.filter((t) => t.state !== "Needs you" && t.state !== "Failed") });
var both = { activity: [...activity(), ...runActivity()] };
var tiles = {
  // U2
  "run-issue": serve6(model2([issueRun()])),
  "run-issue-steps": serve6(model2([issueRun()]), steps(issueRun())),
  "run-merge-ready": serve6(model2([mergeReady2()])),
  "run-checks-failing": serve6(model2([checksFailing()])),
  "run-no-steps": serve6(model2([noSteps()])),
  // U3
  "run-task": serve6(model2([taskRun()])),
  "run-task-steps": serve6(model2([taskRun()]), steps(taskRun())),
  "run-task-needs-you": serve6(model2([taskNeedsYou()])),
  "run-task-failed": serve6(model2([taskFailed()])),
  "run-task-done": serve6(model2([taskDone()])),
  // U6
  "run-done": serve6(model2([merged()])),
  "run-done-steps": serve6(model2([merged()]), steps(merged())),
  "run-task-done-pr": serve6(model2([taskDoneWithPr()])),
  "run-stopped": serve6(model2([taskStopped()])),
  "run-canceled": serve6(model2([canceledRun()])),
  "run-finished-folds": serve6(model2([merged(), taskRun()])),
  "run-issue-needs-you": serve6(model2([issueNeedsYou()])),
  "run-stuck": serve6(model2([stuck()])),
  "run-loading": serve6(model2([loadingRun()])),
  // U8
  "run-stale-read": serve6(model2([staleRead(), taskRun()])),
  "run-all-reads-fail": serve6(model2([staleRead(), taskRun({ readError: { source: "github", message: "x" }, lastReadAt: minsAgo2(4) })])),
  // U4
  "runs-with-epic": serve6(model2([taskRun()], [epicA()], both)),
  "runs-with-epic-lanes": serve6(model2([taskRun()], [epicA()], both), { tab: "lanes" }),
  "runs-with-epic-activity": serve6(model2([taskRun()], [epicA()], both), { tab: "activity" }),
  "runs-three-with-epic": serve6(model2([taskRun(), issueRun(), taskOther()], [epicA()])),
  "runs-folded-ask": serve6(model2([taskRun(), issueNeedsYou()], [quiet(epicA())])),
  // U9
  "runs-split-lanes": serve6(model2([splitRun(), taskRun()], [quiet(epicA())], { ...both, workspaces: [], lanes: { inUse: 3, cap: 3 } }), { tab: "lanes" }),
  "runs-split-lane-open": serve6(model2([splitRun(), taskRun()], [quiet(epicA())], { lanes: { inUse: 3, cap: 3 } }), { tab: "lanes", "open-lanes": { [`${splitRun().id}:task_ui`]: true } }),
  "run-split-no-epic": serve6(model2([splitRun()]))
};
var runCard = Object.fromEntries(Object.entries(tiles).flatMap(([name, s]) => [[name, s], [`${name}-narrow`, s]]));

// test/model-dump-epic-11.json
var model_dump_epic_11_default = {
  epics: [
    {
      id: "wedgey/orca-plugins#11",
      title: "Session Activity panel: one epic's tickets in Orca's right sidebar",
      url: "https://github.com/wedgey/orca-plugins/issues/11",
      source: {
        kind: "github"
      },
      counts: {
        merged: 2,
        total: 9,
        mergeReady: 0,
        needsYou: 0,
        stuck: 0,
        failed: 0,
        activeLanes: 0,
        cap: 3
      },
      startedAt: "2026-12-06T04:20:28.927Z",
      startedBy: "prompt",
      hasOrchestrator: false,
      end: "running",
      mergeReadyPrs: [],
      failed: null,
      lastReadAt: "2026-12-06T04:20:29.829Z",
      readError: null,
      tickets: [
        {
          id: "wedgey/orca-plugins#12",
          number: 12,
          title: "Panel shell, tabs and epic groups",
          url: "https://github.com/wedgey/orca-plugins/issues/12",
          state: "Blocked",
          profile: null,
          planned: false,
          retry: {
            count: 0,
            max: 1,
            firstProfile: null,
            firstError: null
          },
          prs: [],
          verdict: null,
          blockers: [
            "wedgey/orca-plugins#20"
          ],
          branch: null,
          startedAt: null,
          lastActivityAt: null,
          error: null,
          hasSession: false,
          holdsLane: false,
          question: null
        },
        {
          id: "wedgey/orca-plugins#13",
          number: 13,
          title: "Ticket row and every state",
          url: "https://github.com/wedgey/orca-plugins/issues/13",
          state: "Blocked",
          profile: null,
          planned: false,
          retry: {
            count: 0,
            max: 1,
            firstProfile: null,
            firstError: null
          },
          prs: [],
          verdict: null,
          blockers: [
            "wedgey/orca-plugins#12"
          ],
          branch: null,
          startedAt: null,
          lastActivityAt: null,
          error: null,
          hasSession: false,
          holdsLane: false,
          question: null
        },
        {
          id: "wedgey/orca-plugins#14",
          number: 14,
          title: "Needs-you reply in the ticket row",
          url: "https://github.com/wedgey/orca-plugins/issues/14",
          state: "Blocked",
          profile: null,
          planned: false,
          retry: {
            count: 0,
            max: 1,
            firstProfile: null,
            firstError: null
          },
          prs: [],
          verdict: null,
          blockers: [
            "wedgey/orca-plugins#13"
          ],
          branch: null,
          startedAt: null,
          lastActivityAt: null,
          error: null,
          hasSession: false,
          holdsLane: false,
          question: null
        },
        {
          id: "wedgey/orca-plugins#15",
          number: 15,
          title: "Start epic form",
          url: "https://github.com/wedgey/orca-plugins/issues/15",
          state: "Blocked",
          profile: null,
          planned: false,
          retry: {
            count: 0,
            max: 1,
            firstProfile: null,
            firstError: null
          },
          prs: [],
          verdict: null,
          blockers: [
            "wedgey/orca-plugins#12"
          ],
          branch: null,
          startedAt: null,
          lastActivityAt: null,
          error: null,
          hasSession: false,
          holdsLane: false,
          question: null
        },
        {
          id: "wedgey/orca-plugins#16",
          number: 16,
          title: "Status bar and notifications",
          url: "https://github.com/wedgey/orca-plugins/issues/16",
          state: "Blocked",
          profile: null,
          planned: false,
          retry: {
            count: 0,
            max: 1,
            firstProfile: null,
            firstError: null
          },
          prs: [],
          verdict: null,
          blockers: [
            "wedgey/orca-plugins#12"
          ],
          branch: null,
          startedAt: null,
          lastActivityAt: null,
          error: null,
          hasSession: false,
          holdsLane: false,
          question: null
        },
        {
          id: "wedgey/orca-plugins#17",
          number: 17,
          title: "Epic end and read errors",
          url: "https://github.com/wedgey/orca-plugins/issues/17",
          state: "Blocked",
          profile: null,
          planned: false,
          retry: {
            count: 0,
            max: 1,
            firstProfile: null,
            firstError: null
          },
          prs: [],
          verdict: null,
          blockers: [
            "wedgey/orca-plugins#13"
          ],
          branch: null,
          startedAt: null,
          lastActivityAt: null,
          error: null,
          hasSession: false,
          holdsLane: false,
          question: null
        },
        {
          id: "wedgey/orca-plugins#18",
          number: 18,
          title: "Spike: can the worker run gh and orca, and where does the lane profile live",
          url: "https://github.com/wedgey/orca-plugins/issues/18",
          state: "Merged",
          profile: null,
          planned: false,
          retry: {
            count: 0,
            max: 1,
            firstProfile: null,
            firstError: null
          },
          prs: [
            {
              number: 22,
              url: "https://github.com/wedgey/orca-plugins/pull/22",
              state: "Merged",
              checks: {
                done: 0,
                total: 0,
                failing: 0,
                running: false
              },
              review: null
            }
          ],
          verdict: null,
          blockers: [],
          branch: "spike/18-worker-cli-profile",
          startedAt: null,
          lastActivityAt: null,
          error: null,
          hasSession: false,
          holdsLane: false,
          question: null
        },
        {
          id: "wedgey/orca-plugins#19",
          number: 19,
          title: "Repo scaffold: orca-plugins monorepo with the session-activity plugin",
          url: "https://github.com/wedgey/orca-plugins/issues/19",
          state: "Merged",
          profile: null,
          planned: false,
          retry: {
            count: 0,
            max: 1,
            firstProfile: null,
            firstError: null
          },
          prs: [
            {
              number: 21,
              url: "https://github.com/wedgey/orca-plugins/pull/21",
              state: "Merged",
              checks: {
                done: 0,
                total: 0,
                failing: 0,
                running: false
              },
              review: null
            }
          ],
          verdict: null,
          blockers: [],
          branch: "feat/19-repo-scaffold",
          startedAt: null,
          lastActivityAt: null,
          error: null,
          hasSession: false,
          holdsLane: false,
          question: null
        },
        {
          id: "wedgey/orca-plugins#20",
          number: 20,
          title: "Worker data path: epic state, requests and pushes for the panel and status bar",
          url: "https://github.com/wedgey/orca-plugins/issues/20",
          state: "PR open",
          profile: null,
          planned: false,
          retry: {
            count: 0,
            max: 1,
            firstProfile: null,
            firstError: null
          },
          prs: [
            {
              number: 23,
              url: "https://github.com/wedgey/orca-plugins/pull/23",
              state: "Open",
              checks: {
                done: 0,
                total: 0,
                failing: 0,
                running: false
              },
              review: null
            }
          ],
          verdict: null,
          blockers: [],
          branch: "feat/20-worker-data-path",
          startedAt: null,
          lastActivityAt: null,
          error: null,
          hasSession: false,
          holdsLane: false,
          question: null
        }
      ]
    }
  ],
  activity: [
    {
      type: "Epic started",
      epicId: "wedgey/orca-plugins#11",
      ticketId: null,
      at: "2026-12-06T04:20:28.927Z"
    }
  ]
};

// src/scenarios/shell.ts
var id3 = (n) => `wedgey/orca-plugins#${n}`;
var quiet2 = () => {
  const m = oneEpic();
  m.epics[0].tickets = m.epics[0].tickets.map((t) => t.number === 1105 ? { ...t, lastActivityAt: new Date(Date.now() - 34 * 6e4).toISOString() } : t);
  return m;
};
var serve7 = (model3) => ({ requests: { "epics.get": model3 } });
var shell = {
  "shell-two-epics": serve7(twoEpics()),
  "shell-second-epic-open": { ...serve7(twoEpics()), persisted: { plugin: { "open-epics": { "wedgey/orca-plugins#1103": false, "wedgey/orca-plugins#1140": true } } } },
  // shortcut: a check frame has no act, so keyboard focus is not drawn; the ring is host-drawn on the same frame, shot on the Mac.
  "shell-focus-epic-row": { ...serve7(twoEpics()), persisted: { plugin: { "open-epics": { "wedgey/orca-plugins#1103": false, "wedgey/orca-plugins#1140": true } } } },
  "shell-first-load": serve7({ epics: [loadingEpic()], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] }),
  "shell-one-epic": serve7(oneEpic()),
  // A workspace links the epic and no Orca run exists: GitHub states only, no session links.
  "shell-linked-epic": serve7(linkedEpic()),
  "shell-linked-epic-narrow": serve7(linkedEpic()),
  "shell-narrow": serve7(twoEpics()),
  // After Reply: #1107 open, so the header drops its "1 needs you" chip.
  "shell-ask-open": { ...serve7(oneEpic()), persisted: { plugin: { "open-tickets": { [id3(1107)]: true } } } },
  "lanes-tab": { ...serve7(twoEpics()), persisted: { plugin: { tab: "lanes" } } },
  "lanes-tab-narrow": { ...serve7(twoEpics()), persisted: { plugin: { tab: "lanes" } } },
  "lanes-tab-row-open": { ...serve7(twoEpics()), persisted: { plugin: { tab: "lanes", "open-lanes": { [id3(1105)]: true } } } },
  "lanes-tab-one-epic-stuck": { ...serve7(quiet2()), persisted: { plugin: { tab: "lanes" } } },
  "activity-tab-narrow": { ...serve7(twoEpics()), persisted: { plugin: { tab: "activity" } } },
  "activity-tab": { ...serve7(twoEpics()), persisted: { plugin: { tab: "activity" } } },
  "shell-real-model": serve7(model_dump_epic_11_default)
};

// src/scenarios/start-epic.ts
var A = epicA().id;
var B = epicB().id;
var repo2 = "wedgey/orca-plugins";
var E = (n, title, ticketCount) => ({ id: `${repo2}#${n}`, title, ticketCount });
var open4 = (epics = [E(1150, "Coupon codes", 9), E(1151, "Gift cards", 4)], running = []) => ({ epics, running, repo: repo2 });
var form = (patch2) => ({ plugin: { "start-form": { open: true, epicId: "", notes: "", phase: "idle", error: "", ...patch2 } } });
var empty2 = { "epics.get": { epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } };
var withEpics = { "epics.get": twoEpics() };
var skill = { "settings.skill": { skill: "run-epic" } };
var issues = () => ({ issues: [{ id: `${repo2}#1171`, title: "Coupon total rounds down at checkout" }, { id: `${repo2}#1172`, title: "Footer links open in the same tab" }], running: [], repo: repo2 });
var startEpic = {
  "start-form": { requests: { ...empty2, "epics.open": open4(), ...skill }, persisted: form({}) },
  "start-card": { requests: { ...withEpics, "epics.open": open4(void 0, [A, B]), ...skill }, persisted: form({}) },
  // shortcut: a check frame has no act, so an open Select menu is not drawn; the closed Select is the frame and the menu is shot on the Mac.
  "start-select-open": { requests: { ...withEpics, "epics.open": open4(void 0, [A, B]), ...skill }, persisted: form({}) },
  "start-select-loading": { requests: { ...empty2, "epics.open": () => new Promise((r) => setTimeout(() => r(open4()), 1500)) }, persisted: form({}) },
  "start-no-open-epics": { requests: { ...withEpics, "epics.open": open4([], [A, B]) }, persisted: form({}) },
  "start-starting": { requests: { ...withEpics, "epics.open": open4(), ...skill }, persisted: form({ epicId: `${repo2}#1150`, phase: "starting" }) },
  "start-starting-empty": { requests: { ...empty2, "epics.open": open4(), ...skill }, persisted: form({ epicId: `${repo2}#1150`, phase: "starting" }) },
  "start-error": {
    requests: { ...withEpics, "epics.open": open4(), ...skill },
    persisted: form({ epicId: `${repo2}#1150`, phase: "error", error: "The orchestrator session didn't open: claude isn't installed in this workspace." })
  },
  "start-no-pick": { requests: { ...withEpics, "epics.open": open4(), ...skill }, persisted: form({ phase: "nopick" }) },
  "start-load-failed": { requests: { ...empty2, "epics.open": { error: "failed", reason: "gh: could not reach github.com" } }, persisted: form({}) },
  "start-no-task-manager": { requests: { ...empty2, "epics.open": { error: "not_found", reason: "CLI not found: tried gh, /opt/homebrew/bin/gh, /usr/local/bin/gh" } }, persisted: form({}) },
  // U1 and U7: the tabs.
  "start-issue-tab": { requests: { ...empty2, "epics.open": open4(), "issues.open": issues(), ...skill }, persisted: form({ tab: "issue", issueId: `${repo2}#1171` }) },
  "start-task-tab": { requests: { ...empty2, "epics.open": open4(), "issues.open": issues(), ...skill }, persisted: form({ tab: "task", text: "Update the README for release 0.3.5" }) },
  "start-epic-tab-running": { requests: { ...withEpics, "epics.open": open4([E(1150, "Coupon codes", 6)], [A]), "issues.open": issues(), ...skill }, persisted: form({}) },
  "start-issue-no-pick": { requests: { ...empty2, "epics.open": open4(), "issues.open": issues(), ...skill }, persisted: form({ tab: "issue", phase: "nopick" }) },
  "start-task-no-pick": { requests: { ...empty2, "epics.open": open4(), "issues.open": issues(), ...skill }, persisted: form({ tab: "task", phase: "nopick" }) },
  "start-issue-is-epic": { requests: { ...empty2, "epics.open": open4(), "issues.open": issues(), ...skill }, persisted: form({ tab: "issue", issueId: `${repo2}#1171`, phase: "invalid", error: "This issue is an epic. Use the Epic tab." }) },
  "start-issue-launch-failed": {
    requests: { ...empty2, "epics.open": open4(), "issues.open": issues(), ...skill },
    persisted: form({ tab: "issue", issueId: `${repo2}#1171`, phase: "error", error: "Agent claude is not installed in this workspace." })
  },
  "start-issue-loading": { requests: { ...empty2, "epics.open": open4(), "issues.open": () => new Promise((r) => setTimeout(() => r(issues()), 1500)) }, persisted: form({ tab: "issue" }) },
  "start-issue-load-failed": { requests: { ...empty2, "epics.open": open4(), "issues.open": { error: "failed", reason: "gh: could not reach github.com" } }, persisted: form({ tab: "issue" }) },
  "start-issue-no-task-manager": { requests: { ...empty2, "epics.open": open4(), "issues.open": { error: "not_found", reason: "CLI not found" } }, persisted: form({ tab: "issue" }) },
  "start-skill-missing": { requests: { ...empty2, "epics.open": open4(), "issues.open": issues(), "settings.skill": { skill: null } }, persisted: form({}) }
  // The palette toast points at the panel with no epic: that frame is `empty-activity`. The toast itself is a Mac step.
};

// src/scenarios/work.ts
var agent = (state, extra = {}) => ({ state, agent: "claude", title: null, step: null, message: null, since: minsAgo2(4), ...extra });
var work = (extra = {}) => ({
  id: "|repo::/work/checkout-copy",
  title: "Compare two checkout layouts",
  name: "checkout-copy",
  branch: "wedgey/checkout-copy",
  focused: true,
  shownIn: null,
  issue: null,
  pr: null,
  agent: agent("Working", { title: "Compare two checkout layouts", step: "Reading the cart tests" }),
  agents: 1,
  lastActivityAt: minsAgo2(0),
  ...extra
});
var child = (name, extra) => work({ id: `|repo::/work/${name}`, name, branch: `wedgey/${name}`, focused: false, ...extra });
var workModel = (workspaces, extra = {}) => ({ epics: [], runs: [], workspaces, lanes: { inUse: 0, cap: 3 }, activity: [], ...extra });
var epicAtWork = () => {
  const reviewing = agent("Working", { title: "PR #1176 review: 12 fixes", step: "Running the e2e spec" });
  const e = epic(1103, "Order history: list and detail", [
    ticket(1103, 1104, "Order list", "Merged"),
    ticket(1103, 1105, "Order details with every line item and its refunds", "PR open", { prs: [{ ...pr3(1176, "Open"), checks: { done: 2, total: 4, failing: 2, running: false } }], agent: reviewing }),
    ticket(1103, 1106, "Terms page", "In review", { holdsLane: false }),
    ticket(1103, 1107, "Reorder button", "Queued")
  ]);
  return workModel(
    [
      child("order-history", { focused: true, shownIn: e.id, agent: agent("Idle", { since: minsAgo2(12) }) }),
      child("order-1105", { shownIn: e.tickets[1].id, agent: reviewing }),
      child("fix-flaky-cart", { title: "Fix the flaky cart test", agent: agent("Working", { title: "Fix the flaky cart test", step: "Bash" }) }),
      child("gate-1174", { title: "Close the content gaps", agent: null, pr: pr3(1174, "Merged") })
    ],
    { epics: [e], lanes: { inUse: 1, cap: 3 } }
  );
};
var step2 = (id4, title, state) => ({ id: id4, title, state, startedAt: null, waitsFor: [], error: null });
var todo = () => [step2("t1", "Draw both layouts", "Done"), step2("t2", "Measure the checkout time", "Doing"), step2("t3", "Write the comparison", "To do")];
var unread = () => {
  const e = epic(1103, "Order history: list and detail", [ticket(1103, 1104, "Order list", "Merged"), ticket(1103, 1105, "Order details with every line item and its refunds", "Unknown"), ticket(1103, 1106, "Terms page", "Unknown")], {
    readError: { source: "orca", message: "orca timed out" }
  });
  return workModel([], { epics: [e] });
};
var asking2 = () => {
  const m = epicAtWork();
  return { ...m, workspaces: m.workspaces.map((w, i) => i ? w : { ...w, agent: agent("Needs you", { message: "Merge #1105 now?" }) }) };
};
var tiles2 = {
  "work-no-ticket": workModel([work()]),
  "work-needs-you": workModel([work({ agent: agent("Needs you", { message: "Keep the old layout behind a flag?" }) })]),
  "work-linked-issue": workModel([work({ issue: { label: "SHOP-41", title: "Coupon total rounds down", url: "https://example.atlassian.net/browse/SHOP-41" }, title: "Coupon total rounds down", pr: pr3(1180, "Draft") })]),
  "work-children": workModel([work(), child("fix-flaky-cart", { title: "Fix the flaky cart test" }), child("gate-1174", { title: "Close the content gaps", agent: null, pr: pr3(1174, "Merged") })]),
  "work-todo": workModel([work({ steps: todo() })]),
  "work-todo-ask": workModel([work({ todo: "ask" })]),
  "work-todo-asked": workModel([work({ todo: "asked" })]),
  "work-epic": epicAtWork(),
  "work-run-unread": unread(),
  "work-unreachable": workModel([], { workspacesError: { lastReadAt: null } }),
  "work-orchestrator-asks": asking2()
};
var workScenarios = Object.fromEntries(
  Object.entries(tiles2).flatMap(([name, m]) => [name, `${name}-narrow`].map((n) => [n, { requests: { "epics.get": m } }]))
);
workScenarios["work-todo-open"] = { requests: { "epics.get": tiles2["work-todo"] }, persisted: { plugin: { "open-steps": { [work().id]: true } } } };

// src/panel.check.ts
var all = { ...empty, ...epicEnd, ...jiraEpic, ...reply, ...runCard, ...shell, ...startEpic, ...statusBar, ...ticketRow, ...workScenarios };
var third = process.env.CHECK_THIRD;
var panel_check_default = defineCheck(third ? Object.fromEntries(Object.entries(all).filter((_, i) => i % 3 === Number(third))) : all);
export {
  panel_check_default as default
};
