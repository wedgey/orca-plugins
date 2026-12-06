// src/panel.check.ts
import { defineCheck } from "orca/testing";

// src/scenarios/empty.ts
var empty = { empty: {} };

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
var epicA = () => epic(1103, "Order history", [
  ticket(1103, 1104, "Order list", "Merged"),
  ticket(1103, 1105, "Order details", "In review", { prs: [{ number: 31, url: "https://github.com/wedgey/orca-plugins/pull/31", state: "Open", checks: { done: 3, total: 3, failing: 0, running: false }, review: null }], verdict: { state: "changes requested", findings: 2 } }),
  ticket(1103, 1107, "Empty and error states", "Needs you", { question: asks("Should an empty history show the Start epic button, or only a short line saying there is nothing yet?", 6) }),
  ticket(1103, 1109, "Reorder from history", "Queued"),
  ticket(1103, 1112, "Export to CSV", "Failed", { error: "check failed twice", retry: { count: 1, max: 1, firstProfile: null, firstError: "check failed" } })
]);
var epicB = () => epic(1140, "Billing portal", [
  ticket(1140, 1141, "Invoice list", "Running"),
  ticket(1140, 1142, "Payment methods", "Needs you", { question: asks("Which card brands should the portal accept?", 2) }),
  ticket(1140, 1143, "Receipts", "Queued")
]);
var loadingEpic = () => epic(1103, "Order history", [], { lastReadAt: null, counts: countEpic([], 3) });
var act = (type, epicId, ticketId, m) => ({ type, epicId, ticketId, at: minsAgo(m) });
var id = (n) => `wedgey/orca-plugins#${n}`;
var activity = () => [
  act("Needs you", id(1103), id(1107), 6),
  act("Reviewer verdict", id(1103), id(1105), 14),
  act("PR opened", id(1103), id(1105), 25),
  act("Merged", id(1103), id(1104), 61),
  act("Failed after retry", id(1103), id(1112), 90),
  act("Lane started", id(1103), id(1105), 118),
  act("Epic started", id(1103), null, 120)
];
var twoEpics = () => ({ epics: [epicA(), epicB()], activity: activity() });
var oneEpic = () => ({ epics: [epicA()], activity: activity() });

// src/scenarios/shell.ts
var serve = (model) => ({ requests: { "epics.get": model } });
var shell = {
  "shell-two-epics": serve(twoEpics()),
  "shell-second-epic-open": { ...serve(twoEpics()), persisted: { plugin: { "open-epics": { "wedgey/orca-plugins#1103": false, "wedgey/orca-plugins#1140": true } } } },
  // shortcut: a check frame has no act, so keyboard focus is not drawn; the ring is host-drawn on the same frame, shot on the Mac.
  "shell-focus-epic-row": { ...serve(twoEpics()), persisted: { plugin: { "open-epics": { "wedgey/orca-plugins#1103": false, "wedgey/orca-plugins#1140": true } } } },
  "shell-first-load": serve({ epics: [loadingEpic()], activity: [] }),
  "shell-one-epic": serve(oneEpic()),
  "shell-narrow": serve({ epics: [epic(1200, "A long epic title that has to wrap at two hundred and twenty pixels wide without cutting anything off", [ticket(1200, 1201, "A long ticket title that wraps on a narrow panel and still reads", "Needs you", { question: { text: "A long question that keeps going to show how the callout clamps it to a couple of lines when the panel is narrow.", askedAt: (/* @__PURE__ */ new Date()).toISOString(), replySupported: true } })])], activity: [] }),
  "lanes-tab": { ...serve(twoEpics()), persisted: { plugin: { tab: "lanes" } } },
  "activity-tab": { ...serve(twoEpics()), persisted: { plugin: { tab: "activity" } } },
  "shell-real-model": serve(model_dump_epic_11_default)
};

// src/panel.check.ts
var panel_check_default = defineCheck({ ...empty, ...shell });
export {
  panel_check_default as default
};
