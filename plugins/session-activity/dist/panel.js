// src/panel.tsx
import { plugin as plugin2, set as set2 } from "orca";

// src/panel/shell.tsx
import { Badge, Button as Button2, Callout, Card, Collapsible, Heading, Link, List, ListItem, Progress, RelativeTime, Row, Separator, Spinner, Stack, Tab, Tabs, Text as Text2, plugin, read, set, update } from "orca";

// src/panel/start-epic.tsx
import { Button } from "orca";
import { jsx } from "orca/jsx-runtime";
function StartEpic(_props) {
  return /* @__PURE__ */ jsx(Button, { size: "xs", variant: "outline", children: "Start epic" });
}

// src/panel/ticket-row.tsx
import { Text } from "orca";
import { jsx as jsx2 } from "orca/jsx-runtime";
function TicketRow({ ticket }) {
  return /* @__PURE__ */ jsx2(Text, { children: `#${ticket.number} ${ticket.title}` });
}

// src/panel/shell-derive.ts
var numberOf = (id) => id.slice(id.lastIndexOf("#") + 1);
var epicTitle = (e) => e.title ? `#${numberOf(e.id)} ${e.title}` : `#${numberOf(e.id)}`;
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
function eventLine(ev, t) {
  const pr = t?.prs[0] ? { number: t.prs[0].number, url: t.prs[0].url } : null;
  switch (ev.type) {
    case "Reviewer verdict": {
      const v = t?.verdict;
      if (v?.state === "changes requested") return { title: `Changes requested (${v.findings ?? 0})`, icon: "flag", pr: null };
      return { title: v?.state === "reviewing" ? "Reviewer: Reviewing" : "Reviewer: Approved", icon: "check", pr: null };
    }
    case "Failed after retry":
      return { title: `Failed after Retry ${t?.retry.count ?? 1} of ${t?.retry.max ?? 1}`, icon: "error", pr: null };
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

// src/panel/shell-state.ts
import { atom } from "orca";
var modelAtom = atom(null);
var tabAtom = atom("tab", "tickets", { persist: "plugin" });
var openEpicsAtom = atom("open-epics", {}, { persist: "plugin" });
var openTicketsAtom = atom("open-tickets", {}, { persist: "plugin" });

// src/panel/shell.tsx
import { jsx as jsx3, jsxs } from "orca/jsx-runtime";
var isFirstLoad = (e) => e.lastReadAt === null && e.tickets.length === 0;
var mergedLine = (e) => `${e.counts.merged} of ${e.counts.total} merged`;
var lanesLine = (e) => `${e.counts.activeLanes} of ${e.counts.cap} lanes active`;
var percent = (e) => e.counts.total ? Math.round(100 * e.counts.merged / e.counts.total) : 0;
var loading = (e) => /* @__PURE__ */ jsx3(Spinner, { label: `Loading #${numberOf(e.id)} from GitHub\u2026` });
function goTo(epic, ticket) {
  set(tabAtom, "tickets");
  update(openEpicsAtom, (m) => ({ ...m, [epic.id]: true }));
  update(openTicketsAtom, (m) => ({ ...m, [ticket.id]: true }));
}
function GoTo({ epic, ticket, many }) {
  const label = `Go to #${ticket.number}`;
  return many ? /* @__PURE__ */ jsx3(Button2, { size: "xs", variant: "outline", onPress: () => goTo(epic, ticket), children: label }) : /* @__PURE__ */ jsx3(Link, { onPress: () => goTo(epic, ticket), children: label });
}
function Alerts({ epics, now }) {
  const many = epics.length > 1;
  const { asks, failed } = callouts(epics);
  const where = (e) => many ? ` \xB7 in #${numberOf(e.id)} ${e.title}` : "";
  return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
    asks.map(({ epic, ticket }) => /* @__PURE__ */ jsx3(Callout, { tone: "warning", icon: "warning", title: many ? `#${ticket.number} ${ticket.title}${where(epic)}` : `#${ticket.number} needs you`, children: /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
      /* @__PURE__ */ jsx3(Text2, { muted: true, size: "xs", children: askedLine(ticket, now) ?? "" }),
      /* @__PURE__ */ jsx3(Text2, { children: clamp(ticket.question?.text ?? "") }),
      /* @__PURE__ */ jsx3(GoTo, { epic, ticket, many })
    ] }) }, ticket.id)),
    failed.map(({ epic, ticket }) => /* @__PURE__ */ jsx3(Callout, { tone: "danger", icon: "error", title: `#${ticket.number} failed${where(epic)}`, children: /* @__PURE__ */ jsx3(GoTo, { epic, ticket, many }) }, ticket.id))
  ] });
}
function Tickets({ epic, now }) {
  const openTickets = read(openTicketsAtom);
  return /* @__PURE__ */ jsx3(Stack, { gap: "sm", children: epic.tickets.map((t) => /* @__PURE__ */ jsx3(TicketRow, { ticket: t, epic, now, open: openTickets[t.id] ?? false, onOpenChange: (o) => update(openTicketsAtom, (m) => ({ ...m, [t.id]: o })) }, t.id)) });
}
function Group({ epic, index, now }) {
  const open = read(openEpicsAtom)[epic.id] ?? index === 0;
  return /* @__PURE__ */ jsx3(Collapsible, { title: epicTitle(epic), description: `${mergedLine(epic)} \xB7 ${lanesLine(epic)}`, open, onChange: (o) => update(openEpicsAtom, (m) => ({ ...m, [epic.id]: o })), children: isFirstLoad(epic) ? loading(epic) : /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
    /* @__PURE__ */ jsx3(Progress, { label: mergedLine(epic), value: percent(epic) }),
    /* @__PURE__ */ jsx3(Tickets, { epic, now })
  ] }) });
}
function TicketsTab({ epics, now }) {
  if (epics.length === 1) return isFirstLoad(epics[0]) ? loading(epics[0]) : /* @__PURE__ */ jsx3(Tickets, { epic: epics[0], now });
  return /* @__PURE__ */ jsx3(Stack, { gap: "sm", children: epics.map((e, i) => /* @__PURE__ */ jsx3(Group, { epic: e, index: i, now }, e.id)) });
}
function LanesTab({ epics, now }) {
  return /* @__PURE__ */ jsx3(Stack, { gap: "md", children: epics.map((epic, i) => {
    const { cards, queued } = lanesOf(epic);
    return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
      i > 0 && /* @__PURE__ */ jsx3(Separator, {}),
      /* @__PURE__ */ jsx3(Text2, { weight: "semibold", children: epicTitle(epic) }),
      /* @__PURE__ */ jsx3(Text2, { muted: true, size: "xs", children: `${mergedLine(epic)} \xB7 ${lanesLine(epic)}` }),
      cards.map((t) => /* @__PURE__ */ jsx3(Card, { title: `#${t.number} ${t.title}`, description: profileLine(t.profile), children: /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
        /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", wrap: true, children: [
          /* @__PURE__ */ jsx3(Badge, { tone: stateTone(t.state), children: t.state }),
          /* @__PURE__ */ jsx3(Text2, { muted: true, size: "xs", children: laneStateLine(t, now) ?? "" })
        ] }),
        /* @__PURE__ */ jsxs(Row, { gap: "md", wrap: true, children: [
          /* @__PURE__ */ jsx3(Link, { href: t.url, children: `#${t.number} on GitHub` }),
          t.hasSession && /* @__PURE__ */ jsx3(Link, { onPress: () => void plugin.request("session.open", { kind: "lane", ticketId: t.id }), children: "Open lane session" })
        ] })
      ] }) }, t.id)),
      queued.map((t) => /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", wrap: true, children: [
        /* @__PURE__ */ jsx3(Badge, { tone: "neutral", children: "Queued" }),
        /* @__PURE__ */ jsx3(Link, { href: t.url, children: `#${t.number}` }),
        /* @__PURE__ */ jsx3(Text2, { muted: true, size: "xs", children: "starts when a lane is free" })
      ] }, t.id))
    ] }, epic.id);
  }) });
}
var ACTIVITY_MAX = 50;
function ActivityTab({ model }) {
  const byId = new Map(model.epics.flatMap((e) => e.tickets.map((t) => [t.id, t])));
  const events = [...model.activity].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, ACTIVITY_MAX);
  return /* @__PURE__ */ jsx3(List, { label: "Newest first", children: events.map((ev, i) => {
    const t = ev.ticketId ? byId.get(ev.ticketId) : void 0;
    const line = eventLine(ev, t);
    return /* @__PURE__ */ jsx3(ListItem, { icon: line.icon, title: line.title, children: /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", wrap: true, children: [
      ev.type === "Needs you" && t?.state === "Needs you" && /* @__PURE__ */ jsx3(Badge, { tone: "warning", children: "Needs you" }),
      t ? /* @__PURE__ */ jsx3(Link, { href: t.url, children: `#${t.number}` }) : /* @__PURE__ */ jsx3(Link, { href: model.epics.find((e) => e.id === ev.epicId)?.url, children: `#${numberOf(ev.epicId)}` }),
      line.pr && /* @__PURE__ */ jsx3(Link, { href: line.pr.url, children: `PR #${line.pr.number}` }),
      /* @__PURE__ */ jsx3(RelativeTime, { at: Date.parse(ev.at), muted: true })
    ] }) }, `${ev.at}-${ev.type}-${ev.ticketId ?? ev.epicId}-${i}`);
  }) });
}
function Header({ epics }) {
  const sum = totals(epics);
  const [one] = epics;
  const single = epics.length === 1;
  return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
    /* @__PURE__ */ jsx3(Heading, { level: 3, children: single ? epicTitle(one) : `${epics.length} epics` }),
    single && /* @__PURE__ */ jsx3(Link, { href: one.url, children: `#${numberOf(one.id)} on GitHub` }),
    single && !isFirstLoad(one) && /* @__PURE__ */ jsx3(Progress, { label: mergedLine(one), value: percent(one) }),
    /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", justify: "between", wrap: true, children: [
      /* @__PURE__ */ jsxs(Row, { gap: "xs", align: "center", wrap: true, children: [
        sum.needsYou > 0 && /* @__PURE__ */ jsx3(Badge, { tone: "warning", children: `${sum.needsYou} needs you` }),
        sum.failed > 0 && /* @__PURE__ */ jsx3(Badge, { tone: "danger", children: `${sum.failed} failed` })
      ] }),
      /* @__PURE__ */ jsx3(StartEpic, { runningEpicIds: epics.map((e) => e.id) })
    ] }),
    single && /* @__PURE__ */ jsx3(Text2, { muted: true, size: "xs", children: lanesLine(one) })
  ] });
}
function Shell() {
  const model = read(modelAtom);
  const tab = read(tabAtom);
  const now = Date.now();
  if (!model) return /* @__PURE__ */ jsx3(Spinner, { label: "Loading", labelHidden: true });
  return /* @__PURE__ */ jsxs(Stack, { gap: "md", children: [
    /* @__PURE__ */ jsx3(Header, { epics: model.epics }),
    /* @__PURE__ */ jsxs(Tabs, { label: "Panel", value: tab, onChange: (v) => set(tabAtom, v), children: [
      /* @__PURE__ */ jsx3(Tab, { value: "tickets", label: "Tickets" }),
      /* @__PURE__ */ jsx3(Tab, { value: "lanes", label: "Lanes" }),
      /* @__PURE__ */ jsx3(Tab, { value: "activity", label: "Activity" })
    ] }),
    tab === "tickets" && /* @__PURE__ */ jsxs(Stack, { gap: "md", children: [
      /* @__PURE__ */ jsx3(Alerts, { epics: model.epics, now }),
      /* @__PURE__ */ jsx3(TicketsTab, { epics: model.epics, now })
    ] }),
    tab === "lanes" && /* @__PURE__ */ jsx3(LanesTab, { epics: model.epics, now }),
    tab === "activity" && /* @__PURE__ */ jsx3(ActivityTab, { model })
  ] });
}

// src/panel.tsx
import { jsx as jsx4 } from "orca/jsx-runtime";
function setup(ctx) {
  ctx.subscriptions.push(plugin2.on("epics.changed", (model) => set2(modelAtom, model)));
  plugin2.request("epics.get", {}).then(
    (model) => ctx.signal.aborted || set2(modelAtom, model),
    // shortcut: a failed first read shows no epics; the read-error states are #17's.
    () => ctx.signal.aborted || set2(modelAtom, { epics: [], activity: [] })
  );
}
function Panel() {
  return /* @__PURE__ */ jsx4(Shell, {});
}
export {
  Panel as default,
  setup
};
