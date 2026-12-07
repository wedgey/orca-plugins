// src/panel.check.ts
import { defineCheck } from "orca/testing";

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
    ...extra
  };
}
function epic(number, title, tickets, extra = {}) {
  return {
    id: `wedgey/orca-plugins#${number}`,
    title,
    url: `https://github.com/wedgey/orca-plugins/issues/${number}`,
    source: { kind: "github" },
    counts: countEpic(tickets, 3),
    startedAt: minsAgo(120),
    startedBy: "start-epic",
    hasOrchestrator: true,
    end: "running",
    mergeReadyPrs: [],
    failed: null,
    lastReadAt: minsAgo(1),
    readError: null,
    tickets,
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
var modelOf = (epics) => ({ epics, runs: [], lanes: { inUse: epics.reduce((n, e) => n + e.counts.activeLanes, 0), cap: 3 }, activity: activity() });
var twoEpics = () => modelOf([epicB(), epicA()]);
var oneEpic = () => modelOf([epicA()]);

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
function epicWith(number, total, merged, states = [], extra = {}) {
  const base = number;
  const all = [...states, ...Array(merged).fill("Merged")];
  while (all.length < total) all.push("Queued");
  const tickets = all.map(
    (s, i) => ticket(number, base + i + 1, titleOf(base + i + 1), s, s === "Needs you" ? { question: { text: "Which way?", askedAt: "2026-12-06T10:00:00Z", replySupported: true } } : s === "Failed" ? { error: "check failed twice" } : {})
  );
  return epic(number, TITLES[number] ?? `Epic ${number}`, tickets, { counts: countEpic(tickets, 3), ...extra });
}
var one = (e) => ({ epics: [e], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] });
var two = (a, b) => ({ epics: [a, b], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] });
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
  "status-no-epic": serve({ epics: [], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] }),
  "notification-needs-you": serve(one(epicWith(1103, 9, 1, ["Needs you"]))),
  "notification-failed": serve(one(epicWith(1103, 9, 1, ["Failed"]))),
  "notification-epic-done": serve(one(epicWith(1103, 9, 9, [], { end: "done" })))
};

// src/scenarios/epic-end.ts
var id2 = (n) => `wedgey/orca-plugins#${n}`;
var pr = (n) => `https://github.com/wedgey/orca-plugins/pull/${n}`;
var serve2 = (...epics) => ({ requests: { "epics.get": { epics, runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] } } });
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
var empty = { empty: {}, "empty-activity": { requests: { "epics.get": { epics: [], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] } } } };

// src/scenarios/ticket-row.ts
var mins = (m) => new Date(Date.now() - m * 6e4).toISOString();
var profile = (model, effort) => ({ agent: "claude", model: `${model} 5.5`, effort });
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
  merged: row(1104, "Order list page", "Merged", { profile: sonnet, lastActivityAt: mins(41), prs: [pr2(1119, "Merged", ok(14), "Approved")] }),
  failed: row(1112, "Seed data for e2e", "Failed", { hasSession: true, branch: "wedgey/1112-seed-data", error: "Seed script times out after 120 s on the CI runner.", retry: { count: 1, max: 1, firstProfile: sonnet, firstError: null }, prs: [pr2(1117, "Draft", { done: 3, total: 5, failing: 2, running: false })] }),
  stuck: row(1106, "Order totals chart", "Stuck", { hasSession: true, startedAt: mins(52), lastActivityAt: mins(34), branch: "wedgey/1106-order-totals" })
};
var EPIC_SIZE = 9;
var unseen = (n) => Array.from({ length: Math.max(0, EPIC_SIZE - n) }, () => ({ state: "Queued", holdsLane: false }));
var epicWith2 = (tickets) => epic(1103, "Order history: list and detail", tickets, { counts: countEpic([...tickets, ...unseen(tickets.length)], 3) });
var serve3 = (tickets, open4) => ({
  requests: { "epics.get": { epics: [epicWith2(tickets)], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] } },
  persisted: { plugin: { "open-tickets": Object.fromEntries(tickets.map((t) => [t.id, open4])) } }
});
var endToEnd = row(1113, "End-to-end spec", "Blocked", { profile: null, blockers: [idOf(1107), idOf(1108)] });
var strip = [rows.merged, rows["in-review-two-prs"], rows.running, rows["needs-you"], rows.blocked, rows.queued, rows.failed, endToEnd, { ...rows["merge-ready"], holdsLane: false }];
var ticketRow = {
  ...Object.fromEntries(Object.entries(rows).flatMap(([name, t]) => [[`row-${name}`, serve3([t], true)], [`row-${name}-folded`, serve3([t], false)]])),
  "row-running-details": { ...serve3([rows.running], true), persisted: { plugin: { "open-tickets": { [rows.running.id]: true }, "open-details": { [rows.running.id]: true } } } },
  "row-failed-220": serve3([rows.failed], true),
  "row-folded-350": serve3(strip, false),
  "row-folded-220": serve3(strip, false)
};

// src/scenarios/reply.ts
var mins2 = (m) => new Date(Date.now() - m * 6e4).toISOString();
var QUESTION = "The spec shows two empty states for a user with no orders. Use the catalog's existing empty state, or draw a new one with a 'Browse products' button?";
var TEXT = "Use the catalog's existing empty state.";
var asking = (extra = {}) => ticket(1103, 1107, "Empty and error states", "Needs you", { question: { text: QUESTION, askedAt: mins2(6), replySupported: true, ...extra } });
var open2 = (t, replies = {}) => ({
  persisted: { plugin: { "open-tickets": { [t.id]: true }, replies } }
});
var rec = (t, status, text) => ({
  [t.id]: { status, text, at: Date.now(), askedAt: t.question?.askedAt ?? "" }
});
var serve4 = (t, status, text = "") => ({
  requests: { "epics.get": { epics: [epicWith2([t])], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] } },
  ...open2(t, status ? rec(t, status, text) : {})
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
    requests: { "epics.get": { epics: [b, a], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] } },
    persisted: { plugin: { "open-epics": { [a.id]: true, [b.id]: true }, "open-tickets": { [theirs.id]: true } } }
  };
};
var reply = {
  "reply-rest": serve4(asking()),
  "reply-sending": serve4(asking(), "sending", TEXT),
  "reply-not-sent": serve4(asking(), "failed", TEXT),
  "reply-sent": serve4(sentTicket(), "sent", TEXT),
  "reply-empty": serve4(asking(), "empty", ""),
  "reply-fallback": serve4(asking({ replySupported: false })),
  "reply-other-epic": other()
};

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
var quiet = () => {
  const m = oneEpic();
  m.epics[0].tickets = m.epics[0].tickets.map((t) => t.number === 1105 ? { ...t, lastActivityAt: new Date(Date.now() - 34 * 6e4).toISOString() } : t);
  return m;
};
var serve5 = (model) => ({ requests: { "epics.get": model } });
var shell = {
  "shell-two-epics": serve5(twoEpics()),
  "shell-second-epic-open": { ...serve5(twoEpics()), persisted: { plugin: { "open-epics": { "wedgey/orca-plugins#1103": false, "wedgey/orca-plugins#1140": true } } } },
  // shortcut: a check frame has no act, so keyboard focus is not drawn; the ring is host-drawn on the same frame, shot on the Mac.
  "shell-focus-epic-row": { ...serve5(twoEpics()), persisted: { plugin: { "open-epics": { "wedgey/orca-plugins#1103": false, "wedgey/orca-plugins#1140": true } } } },
  "shell-first-load": serve5({ epics: [loadingEpic()], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] }),
  "shell-one-epic": serve5(oneEpic()),
  "shell-narrow": serve5(twoEpics()),
  // After Reply: #1107 open, so the header drops its "1 needs you" chip.
  "shell-ask-open": { ...serve5(oneEpic()), persisted: { plugin: { "open-tickets": { [id3(1107)]: true } } } },
  "lanes-tab": { ...serve5(twoEpics()), persisted: { plugin: { tab: "lanes" } } },
  "lanes-tab-narrow": { ...serve5(twoEpics()), persisted: { plugin: { tab: "lanes" } } },
  "lanes-tab-row-open": { ...serve5(twoEpics()), persisted: { plugin: { tab: "lanes", "open-lanes": { [id3(1105)]: true } } } },
  "lanes-tab-one-epic-stuck": { ...serve5(quiet()), persisted: { plugin: { tab: "lanes" } } },
  "activity-tab-narrow": { ...serve5(twoEpics()), persisted: { plugin: { tab: "activity" } } },
  "activity-tab": { ...serve5(twoEpics()), persisted: { plugin: { tab: "activity" } } },
  "shell-real-model": serve5(model_dump_epic_11_default)
};

// src/scenarios/start-epic.ts
var A = epicA().id;
var B = epicB().id;
var repo = "wedgey/orca-plugins";
var E = (n, title, ticketCount) => ({ id: `${repo}#${n}`, title, ticketCount });
var open3 = (epics = [E(1150, "Coupon codes", 9), E(1151, "Gift cards", 4)], running = []) => ({ epics, running, repo });
var form = (patch2) => ({ plugin: { "start-form": { open: true, epicId: "", notes: "", phase: "idle", error: "", ...patch2 } } });
var empty2 = { "epics.get": { epics: [], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] } };
var withEpics = { "epics.get": twoEpics() };
var skill = { "settings.skill": { skill: "run-epic" } };
var startEpic = {
  "start-form": { requests: { ...empty2, "epics.open": open3(), ...skill }, persisted: form({}) },
  "start-card": { requests: { ...withEpics, "epics.open": open3(void 0, [A, B]), ...skill }, persisted: form({}) },
  // shortcut: a check frame has no act, so an open Select menu is not drawn; the closed Select is the frame and the menu is shot on the Mac.
  "start-select-open": { requests: { ...withEpics, "epics.open": open3(void 0, [A, B]), ...skill }, persisted: form({}) },
  "start-select-loading": { requests: { ...empty2, "epics.open": () => new Promise((r) => setTimeout(() => r(open3()), 1500)) }, persisted: form({}) },
  "start-no-open-epics": { requests: { ...withEpics, "epics.open": open3([], [A, B]) }, persisted: form({}) },
  "start-starting": { requests: { ...withEpics, "epics.open": open3(), ...skill }, persisted: form({ epicId: `${repo}#1150`, phase: "starting" }) },
  "start-starting-empty": { requests: { ...empty2, "epics.open": open3(), ...skill }, persisted: form({ epicId: `${repo}#1150`, phase: "starting" }) },
  "start-error": {
    requests: { ...withEpics, "epics.open": open3(), ...skill },
    persisted: form({ epicId: `${repo}#1150`, phase: "error", error: "The orchestrator session didn't open: claude isn't installed in this workspace." })
  },
  "start-no-pick": { requests: { ...withEpics, "epics.open": open3(), ...skill }, persisted: form({ phase: "nopick" }) },
  "start-load-failed": { requests: { ...empty2, "epics.open": { error: "failed", reason: "gh: could not reach github.com" } }, persisted: form({}) },
  "start-no-task-manager": { requests: { ...empty2, "epics.open": { error: "not_found", reason: "CLI not found: tried gh, /opt/homebrew/bin/gh, /usr/local/bin/gh" } }, persisted: form({}) }
  // The palette toast points at the panel with no epic: that frame is `empty-activity`. The toast itself is a Mac step.
};

// src/panel.check.ts
var panel_check_default = defineCheck({ ...empty, ...epicEnd, ...reply, ...shell, ...startEpic, ...statusBar, ...ticketRow });
export {
  panel_check_default as default
};
