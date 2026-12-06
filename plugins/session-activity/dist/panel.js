// src/panel.tsx
import { plugin as plugin3, set as set2 } from "orca";

// src/panel/shell.tsx
import { Badge as Badge2, Button as Button2, Callout as Callout2, Card as Card2, Collapsible as Collapsible2, Heading, Link as Link3, List, ListItem, Progress, RelativeTime, Row as Row2, Separator, Spinner, Stack as Stack3, Tab, Tabs, Text as Text3, read as read2, set, update as update2 } from "orca";

// src/panel/lane-link.tsx
import { Callout, Link, Stack, atom, plugin, read, update } from "orca";
import { jsx, jsxs } from "orca/jsx-runtime";
var laneErrorAtom = atom({});
var setError = (id, reason) => update(laneErrorAtom, (m) => {
  const { [id]: _, ...rest } = m;
  return reason === null ? rest : { ...rest, [id]: reason };
});
async function open(ticketId) {
  try {
    const answer = await plugin.request("session.open", { kind: "lane", ticketId });
    setError(ticketId, answer.opened ? null : answer.reason || "Couldn't open the lane session.");
  } catch (e) {
    setError(ticketId, e instanceof Error && e.message ? e.message : "Couldn't open the lane session.");
  }
}
function LaneLink({ ticketId }) {
  const error = read(laneErrorAtom)[ticketId];
  return /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
    /* @__PURE__ */ jsx(Link, { onPress: () => void open(ticketId), children: "Open lane session" }),
    error && /* @__PURE__ */ jsx(Callout, { tone: "warning", icon: "warning", title: error })
  ] });
}

// src/panel/start-epic.tsx
import { Button, Card, Text } from "orca";
import { jsx as jsx2 } from "orca/jsx-runtime";
function StartEpic({ placement, open: open2, onOpenChange }) {
  if (placement === "button") {
    return /* @__PURE__ */ jsx2(Button, { size: "xs", variant: "outline", onPress: () => onOpenChange(!open2), children: "Start epic" });
  }
  if (placement === "form" && !open2) return null;
  return /* @__PURE__ */ jsx2(Card, { title: "Start epic", children: /* @__PURE__ */ jsx2(Text, { muted: true, size: "xs", children: "The form arrives with #15." }) });
}

// src/panel/ticket-row.tsx
import { Badge, Box, Collapsible, KeyValue, Link as Link2, Row, Stack as Stack2, Text as Text2 } from "orca";

// src/panel/shell-derive.ts
var numberOf = (id) => id.slice(id.lastIndexOf("#") + 1);
var epicTitle = (e) => e.title && e.title !== e.id ? `#${numberOf(e.id)} ${e.title}` : `#${numberOf(e.id)}`;
function ago(from, now) {
  const mins = Math.max(1, Math.floor((now - Date.parse(from)) / 6e4));
  if (mins < 60) return `${mins} min`;
  if (mins < 1440) return `${Math.floor(mins / 60)} h${mins % 60 ? ` ${String(mins % 60).padStart(2, "0")} min` : ""}`;
  return `${Math.floor(mins / 1440)} d`;
}
var QUESTION_MAX = 120;
var clamp = (text, max = QUESTION_MAX) => text.length > max ? `${text.slice(0, max).trimEnd()}\u2026` : text;
var askedLine = (t, now) => t.question ? `asked ${ago(t.question.askedAt, now)} ago` : null;
var totals = (epics) => ({
  needsYou: epics.reduce((n, e) => n + e.counts.needsYou, 0),
  failed: epics.reduce((n, e) => n + e.counts.failed, 0)
});
function callouts(epics) {
  const all = epics.flatMap((epic) => epic.tickets.map((ticket) => ({ epic, ticket })));
  const asked = (l) => Date.parse(l.ticket.question?.askedAt ?? "") || 0;
  return {
    asks: all.filter((l) => l.ticket.state === "Needs you").sort((a, b) => asked(b) - asked(a)),
    failed: all.filter((l) => l.ticket.state === "Failed")
  };
}
var lanesOf = (e) => ({
  cards: e.tickets.filter((t) => t.holdsLane),
  queued: e.tickets.filter((t) => t.state === "Queued")
});
var AGENTS = { claude: "Claude Code", codex: "Codex" };
var cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function profileLine(p) {
  if (!p) return void 0;
  return [AGENTS[p.agent] ?? cap(p.agent), p.model && cap(p.model), p.effort].filter(Boolean).join(" \xB7 ");
}
var stateTone = (s) => ({ "Needs you": "warning", Failed: "danger", Stuck: "warning", Merged: "success", "Merge-ready": "success", Running: "accent", "In review": "accent", "PR open": "accent", Queued: "neutral", Blocked: "neutral" })[s];
function laneStateLine(t, now) {
  if (t.state === "Needs you") return "keeps its lane while it waits";
  if (t.verdict?.state === "changes requested" && t.verdict.findings) {
    return `fixing ${t.verdict.findings} review comment${t.verdict.findings === 1 ? "" : "s"}`;
  }
  return t.lastActivityAt ? `last activity ${ago(t.lastActivityAt, now)} ago` : null;
}
function eventLine(ev) {
  const d = ev.detail;
  const pr = d?.pr ?? null;
  switch (ev.type) {
    case "Reviewer verdict": {
      const v = d?.verdict;
      if (v?.state === "changes requested") return { title: `Changes requested (${v.findings ?? 0})`, icon: "flag", pr: null };
      return { title: v?.state === "approved" ? "Reviewer: Approved" : "Reviewer: Reviewing", icon: "check", pr: null };
    }
    case "Failed after retry":
      return { title: `Failed after Retry ${d?.retry?.count ?? 1} of ${d?.retry?.max ?? 1}`, icon: "error", pr: null };
    case "PR opened":
      return { title: ev.type, icon: "branch", pr };
    case "Merged":
      return { title: ev.type, icon: "check", pr };
    case "Needs you":
      return { title: ev.type, icon: "warning", pr: null };
    case "Lane started":
      return { title: ev.type, icon: "play", pr: null };
    case "Epic started":
      return { title: ev.type, icon: "rocket", pr: null };
  }
}

// src/panel/ticket-row/derive.ts
var agoOf = (from, now) => {
  if (!from) return null;
  return now - Date.parse(from) < 6e4 ? "just now" : `${ago(from, now)} ago`;
};
var retryText = (t) => `Retry ${t.retry.count} of ${t.retry.max}`;
var changes = (t) => t.verdict?.findings ? `Changes requested (${t.verdict.findings})` : "Changes requested";
var reviewPr = (t) => t.prs.find((p) => p.state === "Open" || p.state === "Draft") ?? t.prs[0];
function reviewState(t) {
  if (t.verdict) return t.verdict.state;
  if (!["In review", "Merge-ready"].includes(t.state)) return null;
  const review = reviewPr(t)?.review;
  return review === "Changes requested" ? "changes requested" : review === "Approved" ? "approved" : null;
}
function checksText(pr) {
  const { done, total, failing, running } = pr.checks;
  if (failing > 0) return `Checks ${done}/${total} \xB7 ${failing} failing`;
  return running ? "Checks running" : `Checks ${done}/${total}`;
}
var prFacts = (pr) => `\xB7 ${[pr.state, checksText(pr), pr.review].filter(Boolean).join(" \xB7 ")}`;
function foldedLine(t, now) {
  const pr = reviewPr(t);
  switch (t.state) {
    case "Queued":
      return "starts when a lane is free";
    case "Blocked":
      return `Blocked by ${t.blockers.map((b) => `#${numberOf(b)}`).join(", ")}`;
    case "Running":
      if (t.retry.count > 0) return `${retryText(t)} \xB7 started ${agoOf(t.startedAt, now) ?? "just now"}`;
      return t.lastActivityAt ? `last activity ${agoOf(t.lastActivityAt, now)}` : null;
    case "Needs you":
      return `${t.question ? `asked ${agoOf(t.question.askedAt, now)} \xB7 ` : ""}keeps its lane while it waits`;
    case "PR open":
      if (!pr) return null;
      return pr.checks.failing > 0 || !pr.checks.running ? checksText(pr) : `${checksText(pr)} \xB7 review starts after checks`;
    case "In review":
      if (reviewState(t) === "changes requested") return `Reviewer: ${changes(t)}`;
      return ["Reviewer: reviewing", pr?.review].filter(Boolean).join(" \xB7 ");
    case "Merge-ready":
      return "Reviewer: Approved \xB7 ready to merge";
    case "Merged":
      return t.lastActivityAt ? `merged ${agoOf(t.lastActivityAt, now)}` : null;
    case "Failed": {
      const failing = pr?.checks.failing ?? 0;
      const parts = [t.retry.count > 0 && retryText(t), failing > 0 && `${failing} ${failing === 1 ? "check" : "checks"} failing`].filter(Boolean);
      return parts.length ? parts.join(" \xB7 ") : null;
    }
    case "Stuck":
      return t.lastActivityAt ? `No activity for ${ago(t.lastActivityAt, now)}` : null;
  }
}
var hiddenWhenOpen = (t) => t.state === "Failed" || t.state === "In review" && reviewState(t) === "changes requested";
function laneValue(t) {
  switch (t.state) {
    case "Running":
    case "PR open":
      return "Running";
    case "Needs you":
      return "Needs you \xB7 keeps its lane while it waits";
    case "In review":
      return t.verdict?.state === "changes requested" && t.verdict.findings ? `Running \xB7 fixing ${t.verdict.findings} review comment${t.verdict.findings === 1 ? "" : "s"}` : "Waiting for the reviewer";
    case "Merge-ready":
      return "Ready to merge";
    case "Stuck":
      return "Keeps its lane while it waits";
    default:
      return null;
  }
}
function reviewerValue(t) {
  const state = reviewState(t);
  if (state) return { reviewing: "reviewing", approved: "Approved", "changes requested": changes(t) }[state];
  return t.state === "PR open" ? "starts after checks" : t.state === "In review" ? "reviewing" : null;
}
function detailItems(t, epic, now) {
  if (t.state === "Blocked") return [];
  const profile = profileLine(t.profile);
  const live = t.state === "Running" && t.retry.count === 0 || t.state === "Stuck";
  const pr = reviewPr(t);
  const laneFirst = (pr?.checks.failing ?? 0) > 0 || reviewState(t) === "changes requested";
  const lane = laneValue(t) ? { label: "Lane", value: laneValue(t) } : null;
  const reviewer = reviewerValue(t) ? { label: "Reviewer", value: reviewerValue(t) } : null;
  const retried = t.retry.count > 0 && (t.state === "Running" || t.state === "Failed");
  const items = [
    profile ? { label: "Lane profile", value: t.planned ? `${profile} (planned)` : profile } : null,
    t.state === "Queued" ? { label: "Starts", value: `when a lane is free (cap ${epic.counts.cap})` } : null,
    ...laneFirst ? [lane, reviewer] : [reviewer, lane],
    live && t.startedAt ? { label: "Started", value: agoOf(t.startedAt, now) } : null,
    live && t.lastActivityAt ? { label: "Last activity", value: agoOf(t.lastActivityAt, now) } : null,
    t.state === "Merged" && t.lastActivityAt ? { label: "Merged", value: agoOf(t.lastActivityAt, now) } : null,
    retried ? { label: "Retry", value: retryText(t) } : null,
    retried && t.retry.firstProfile ? { label: "First try", value: profileLine(t.retry.firstProfile) ?? null } : null,
    t.branch ? { label: "Branch", value: t.branch, code: true } : null
  ];
  return items.filter((i) => i !== null);
}
function issueUrl(id, epic) {
  const known = epic.tickets.find((x) => x.id === id);
  if (known) return known.url;
  return `https://github.com/${id.slice(0, id.lastIndexOf("#"))}/issues/${numberOf(id)}`;
}

// src/panel/ticket-row.tsx
import { Fragment, jsx as jsx3, jsxs as jsxs2 } from "orca/jsx-runtime";
var TITLE_MIN_WIDTH = 180;
function PrLines({ ticket }) {
  return /* @__PURE__ */ jsx3(Fragment, { children: ticket.prs.map((pr) => /* @__PURE__ */ jsxs2(Row, { gap: "xs", align: "center", wrap: true, children: [
    /* @__PURE__ */ jsx3(Text2, { muted: true, size: "xs", children: "PR" }),
    /* @__PURE__ */ jsx3(Link2, { href: pr.url, children: `#${pr.number}` }),
    /* @__PURE__ */ jsx3(Text2, { size: "xs", children: prFacts(pr) })
  ] }, pr.number)) });
}
function Blockers({ ticket, epic }) {
  if (ticket.blockers.length === 0) return null;
  return /* @__PURE__ */ jsxs2(Row, { gap: "sm", align: "center", wrap: true, children: [
    /* @__PURE__ */ jsx3(Text2, { muted: true, size: "xs", children: "Blocked by" }),
    ticket.blockers.map((b) => /* @__PURE__ */ jsx3(Link2, { href: issueUrl(b, epic), children: `#${numberOf(b)}` }, b))
  ] });
}
function Detail({ ticket, epic, now }) {
  const items = detailItems(ticket, epic, now);
  const note = ticket.state !== "Failed" ? ticket.retry.firstError : null;
  return /* @__PURE__ */ jsxs2(Stack2, { gap: "sm", children: [
    /* @__PURE__ */ jsxs2(Row, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx3(Badge, { tone: stateTone(ticket.state), children: ticket.state }),
      /* @__PURE__ */ jsx3(Link2, { href: ticket.url, children: `#${ticket.number} on GitHub` })
    ] }),
    /* @__PURE__ */ jsx3(PrLines, { ticket }),
    /* @__PURE__ */ jsx3(Blockers, { ticket, epic }),
    note && /* @__PURE__ */ jsx3(Text2, { size: "xs", children: `First try failed: ${note}` }),
    items.length > 0 && /* @__PURE__ */ jsx3(KeyValue, { label: `Ticket #${ticket.number}`, items }),
    ticket.state === "Failed" && ticket.error && /* @__PURE__ */ jsx3(Text2, { size: "xs", tone: "danger", children: ticket.error }),
    (ticket.state === "Failed" || ticket.state === "Stuck") && ticket.hasSession && /* @__PURE__ */ jsx3(LaneLink, { ticketId: ticket.id })
  ] });
}
function TicketRow({ ticket, epic, open: open2, onOpenChange, now }) {
  const line = foldedLine(ticket, now);
  const description = open2 && hiddenWhenOpen(ticket) ? void 0 : line ?? void 0;
  return /* @__PURE__ */ jsxs2(Row, { gap: "sm", align: "start", wrap: true, children: [
    /* @__PURE__ */ jsx3(Box, { grow: true, minWidth: TITLE_MIN_WIDTH, children: /* @__PURE__ */ jsx3(Collapsible, { title: `#${ticket.number} ${ticket.title}`, description, open: open2, onChange: onOpenChange, children: /* @__PURE__ */ jsx3(Detail, { ticket, epic, now }) }) }),
    !open2 && /* @__PURE__ */ jsx3(Box, { paddingY: "sm", children: /* @__PURE__ */ jsx3(Badge, { tone: stateTone(ticket.state), children: ticket.state }) })
  ] });
}

// src/panel/shell-state.ts
import { atom as atom2 } from "orca";
var modelAtom = atom2(null);
var tabAtom = atom2("tab", "tickets", { persist: "plugin" });
var openEpicsAtom = atom2("open-epics", {}, { persist: "plugin" });
var openTicketsAtom = atom2("open-tickets", {}, { persist: "plugin" });
var startOpenAtom = atom2(false);

// src/panel/shell.tsx
import { Fragment as Fragment2, jsx as jsx4, jsxs as jsxs3 } from "orca/jsx-runtime";
var isFirstLoad = (e) => e.lastReadAt === null && e.tickets.length === 0;
var mergedLine = (e) => `${e.counts.merged} of ${e.counts.total} merged`;
var lanesLine = (e) => `${e.counts.activeLanes} of ${e.counts.cap} lanes active`;
var percent = (e) => e.counts.total ? Math.round(100 * e.counts.merged / e.counts.total) : 0;
var loading = (e) => /* @__PURE__ */ jsx4(Spinner, { label: `Loading #${numberOf(e.id)} from GitHub\u2026` });
function goTo(epic, ticket) {
  set(tabAtom, "tickets");
  update2(openEpicsAtom, (m) => ({ ...m, [epic.id]: true }));
  update2(openTicketsAtom, (m) => ({ ...m, [ticket.id]: true }));
}
function GoTo({ epic, ticket, button }) {
  const label = `Go to #${ticket.number}`;
  return button ? /* @__PURE__ */ jsx4(Button2, { size: "xs", variant: "outline", onPress: () => goTo(epic, ticket), children: label }) : /* @__PURE__ */ jsx4(Link3, { onPress: () => goTo(epic, ticket), children: label });
}
function Alerts({ epics, now }) {
  const many = epics.length > 1;
  const { asks, failed } = callouts(epics);
  const where = (e) => many ? ` \xB7 in #${numberOf(e.id)}` : "";
  return /* @__PURE__ */ jsxs3(Stack3, { gap: "sm", children: [
    asks.map(({ epic, ticket }) => /* @__PURE__ */ jsx4(Callout2, { tone: "warning", icon: "warning", title: many ? `#${ticket.number} ${ticket.title}${where(epic)}` : `#${ticket.number} needs you`, children: /* @__PURE__ */ jsxs3(Stack3, { gap: "xs", children: [
      many && /* @__PURE__ */ jsx4(Text3, { muted: true, size: "xs", children: askedLine(ticket, now) ?? "" }),
      many && /* @__PURE__ */ jsx4(Text3, { size: "xs", children: clamp(ticket.question?.text ?? "") }),
      /* @__PURE__ */ jsx4(GoTo, { epic, ticket, button: many })
    ] }) }, ticket.id)),
    failed.map(({ epic, ticket }) => /* @__PURE__ */ jsx4(Callout2, { tone: "danger", icon: "error", title: `#${ticket.number} failed${where(epic)}`, children: /* @__PURE__ */ jsx4(GoTo, { epic, ticket, button: false }) }, ticket.id))
  ] });
}
function Tickets({ epic, now }) {
  const openTickets = read2(openTicketsAtom);
  return /* @__PURE__ */ jsx4(Stack3, { gap: "sm", children: [...epic.tickets].sort((a, b) => a.number - b.number).map((t) => /* @__PURE__ */ jsx4(TicketRow, { ticket: t, epic, now, open: openTickets[t.id] ?? false, onOpenChange: (o) => update2(openTicketsAtom, (m) => ({ ...m, [t.id]: o })) }, t.id)) });
}
function Group({ epic, index, now }) {
  const open2 = read2(openEpicsAtom)[epic.id] ?? index === 0;
  return /* @__PURE__ */ jsx4(Collapsible2, { title: epicTitle(epic), description: `${mergedLine(epic)} \xB7 ${lanesLine(epic)}`, open: open2, onChange: (o) => update2(openEpicsAtom, (m) => ({ ...m, [epic.id]: o })), children: isFirstLoad(epic) ? loading(epic) : /* @__PURE__ */ jsxs3(Stack3, { gap: "sm", children: [
    /* @__PURE__ */ jsx4(Progress, { label: mergedLine(epic), value: percent(epic) }),
    /* @__PURE__ */ jsx4(Tickets, { epic, now })
  ] }) });
}
function TicketsTab({ epics, now }) {
  if (epics.length === 1) return /* @__PURE__ */ jsx4(Tickets, { epic: epics[0], now });
  return /* @__PURE__ */ jsx4(Stack3, { gap: "sm", children: epics.map((e, i) => /* @__PURE__ */ jsx4(Group, { epic: e, index: i, now }, e.id)) });
}
function LanesTab({ epics, now }) {
  return /* @__PURE__ */ jsx4(Stack3, { gap: "md", children: epics.map((epic, i) => {
    const { cards, queued } = lanesOf(epic);
    return /* @__PURE__ */ jsxs3(Stack3, { gap: "sm", children: [
      i > 0 && /* @__PURE__ */ jsx4(Separator, {}),
      /* @__PURE__ */ jsx4(Text3, { weight: "semibold", children: epicTitle(epic) }),
      /* @__PURE__ */ jsx4(Text3, { muted: true, size: "xs", children: `${mergedLine(epic)} \xB7 ${lanesLine(epic)}` }),
      cards.map((t) => /* @__PURE__ */ jsx4(Card2, { title: `#${t.number} ${t.title}`, description: profileLine(t.profile), children: /* @__PURE__ */ jsxs3(Stack3, { gap: "xs", children: [
        /* @__PURE__ */ jsxs3(Row2, { gap: "sm", align: "center", wrap: true, children: [
          /* @__PURE__ */ jsx4(Badge2, { tone: stateTone(t.state), children: t.state }),
          /* @__PURE__ */ jsx4(Text3, { muted: true, size: "xs", children: laneStateLine(t, now) ?? "" })
        ] }),
        /* @__PURE__ */ jsxs3(Row2, { gap: "md", wrap: true, children: [
          /* @__PURE__ */ jsx4(Link3, { href: t.url, children: `#${t.number} on GitHub` }),
          t.hasSession && /* @__PURE__ */ jsx4(LaneLink, { ticketId: t.id })
        ] })
      ] }) }, t.id)),
      queued.map((t) => /* @__PURE__ */ jsxs3(Row2, { gap: "sm", align: "center", wrap: true, children: [
        /* @__PURE__ */ jsx4(Badge2, { tone: "neutral", children: "Queued" }),
        /* @__PURE__ */ jsx4(Link3, { href: t.url, children: `#${t.number}` }),
        /* @__PURE__ */ jsx4(Text3, { muted: true, size: "xs", children: "starts when a lane is free" })
      ] }, t.id))
    ] }, epic.id);
  }) });
}
var ACTIVITY_MAX = 50;
function ActivityTab({ model }) {
  const byId = new Map(model.epics.flatMap((e) => e.tickets.map((t) => [t.id, t])));
  const events = [...model.activity].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, ACTIVITY_MAX);
  return /* @__PURE__ */ jsx4(List, { label: "Newest first", children: events.map((ev, i) => {
    const t = ev.ticketId ? byId.get(ev.ticketId) : void 0;
    const line = eventLine(ev);
    return /* @__PURE__ */ jsx4(ListItem, { icon: line.icon, title: line.title, children: /* @__PURE__ */ jsxs3(Row2, { gap: "sm", align: "center", wrap: true, children: [
      t && /* @__PURE__ */ jsx4(Link3, { href: t.url, children: `#${t.number}` }),
      line.pr && /* @__PURE__ */ jsx4(Link3, { href: line.pr.url, children: `PR #${line.pr.number}` }),
      /* @__PURE__ */ jsx4(Link3, { href: model.epics.find((e) => e.id === ev.epicId)?.url, children: `#${numberOf(ev.epicId)}` }),
      /* @__PURE__ */ jsx4(RelativeTime, { at: Date.parse(ev.at), muted: true }),
      ev.type === "Needs you" && t?.state === "Needs you" && /* @__PURE__ */ jsx4(Badge2, { tone: "warning", children: "Needs you" })
    ] }) }, `${ev.at}-${ev.type}-${ev.ticketId ?? ev.epicId}-${i}`);
  }) });
}
function useStart(epics) {
  return { runningEpicIds: epics.map((e) => e.id), open: read2(startOpenAtom), onOpenChange: (o) => set(startOpenAtom, o) };
}
function Badges({ epics }) {
  const sum = totals(epics);
  return /* @__PURE__ */ jsxs3(Fragment2, { children: [
    sum.needsYou > 0 && /* @__PURE__ */ jsx4(Badge2, { tone: "warning", children: `${sum.needsYou} needs you` }),
    sum.failed > 0 && /* @__PURE__ */ jsx4(Badge2, { tone: "danger", children: `${sum.failed} failed` })
  ] });
}
function Header({ epics }) {
  const start = useStart(epics);
  const [one] = epics;
  if (epics.length > 1) {
    return /* @__PURE__ */ jsxs3(Stack3, { gap: "sm", children: [
      /* @__PURE__ */ jsxs3(Row2, { gap: "sm", align: "center", wrap: true, children: [
        /* @__PURE__ */ jsx4(Heading, { level: 3, children: `${epics.length} epics` }),
        /* @__PURE__ */ jsx4(Badges, { epics })
      ] }),
      /* @__PURE__ */ jsx4(StartEpic, { ...start, placement: "button" })
    ] });
  }
  return /* @__PURE__ */ jsxs3(Stack3, { gap: "sm", children: [
    /* @__PURE__ */ jsx4(Heading, { level: 3, children: epicTitle(one) }),
    /* @__PURE__ */ jsx4(Link3, { href: one.url, children: `#${numberOf(one.id)} on GitHub` }),
    !isFirstLoad(one) && /* @__PURE__ */ jsx4(Progress, { label: mergedLine(one), value: percent(one) }),
    !isFirstLoad(one) && /* @__PURE__ */ jsxs3(Row2, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx4(Badges, { epics }),
      /* @__PURE__ */ jsx4(Text3, { muted: true, size: "xs", children: lanesLine(one) }),
      /* @__PURE__ */ jsx4(StartEpic, { ...start, placement: "button" })
    ] })
  ] });
}
function Shell() {
  const model = read2(modelAtom);
  const tab = read2(tabAtom);
  const start = useStart(model?.epics ?? []);
  const now = Date.now();
  if (!model) return /* @__PURE__ */ jsx4(Spinner, { label: "Loading", labelHidden: true });
  if (model.epics.length === 0) return /* @__PURE__ */ jsx4(StartEpic, { ...start, placement: "panel" });
  const epics = [...model.epics].sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
  if (epics.length === 1 && isFirstLoad(epics[0])) {
    return /* @__PURE__ */ jsxs3(Stack3, { gap: "md", children: [
      /* @__PURE__ */ jsx4(Header, { epics }),
      loading(epics[0])
    ] });
  }
  return /* @__PURE__ */ jsxs3(Stack3, { gap: "md", children: [
    /* @__PURE__ */ jsx4(Header, { epics }),
    /* @__PURE__ */ jsx4(StartEpic, { ...start, placement: "form" }),
    /* @__PURE__ */ jsxs3(Tabs, { label: "Panel", value: tab, onChange: (v) => set(tabAtom, v), children: [
      /* @__PURE__ */ jsx4(Tab, { value: "tickets", label: "Tickets" }),
      /* @__PURE__ */ jsx4(Tab, { value: "lanes", label: "Lanes" }),
      /* @__PURE__ */ jsx4(Tab, { value: "activity", label: "Activity" })
    ] }),
    tab === "tickets" && /* @__PURE__ */ jsxs3(Stack3, { gap: "md", children: [
      /* @__PURE__ */ jsx4(Alerts, { epics, now }),
      /* @__PURE__ */ jsx4(TicketsTab, { epics, now })
    ] }),
    tab === "lanes" && /* @__PURE__ */ jsx4(LanesTab, { epics, now }),
    tab === "activity" && /* @__PURE__ */ jsx4(ActivityTab, { model })
  ] });
}

// src/panel.tsx
import { jsx as jsx5 } from "orca/jsx-runtime";
function setup(ctx) {
  ctx.subscriptions.push(plugin3.on("epics.changed", (model) => set2(modelAtom, model)));
  plugin3.request("epics.get", {}).then(
    (model) => ctx.signal.aborted || set2(modelAtom, model),
    // shortcut: a failed first read shows no epics; the read-error states are #17's.
    () => ctx.signal.aborted || set2(modelAtom, { epics: [], activity: [] })
  );
}
function Panel() {
  return /* @__PURE__ */ jsx5(Shell, {});
}
export {
  Panel as default,
  setup
};
