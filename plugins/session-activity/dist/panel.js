// src/panel.tsx
import { plugin as plugin2, set as set2 } from "orca";

// src/panel/shell.tsx
import { Badge, Button as Button2, Callout, Card as Card2, Collapsible, Heading, Link, List, ListItem, Progress, RelativeTime, Row, Separator, Spinner, Stack, Tab, Tabs, Text as Text3, plugin, read, set, update } from "orca";

// src/panel/start-epic.tsx
import { Button, Card, Text } from "orca";
import { jsx } from "orca/jsx-runtime";
function StartEpic({ placement, open, onOpenChange }) {
  if (placement === "button") {
    return /* @__PURE__ */ jsx(Button, { size: "xs", variant: "outline", onPress: () => onOpenChange(!open), children: "Start epic" });
  }
  if (placement === "form" && !open) return null;
  return /* @__PURE__ */ jsx(Card, { title: "Start epic", children: /* @__PURE__ */ jsx(Text, { muted: true, size: "xs", children: "The form arrives with #15." }) });
}

// src/panel/ticket-row.tsx
import { Text as Text2 } from "orca";
import { jsx as jsx2 } from "orca/jsx-runtime";
function TicketRow({ ticket }) {
  return /* @__PURE__ */ jsx2(Text2, { children: `#${ticket.number} ${ticket.title}` });
}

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

// src/panel/shell-state.ts
import { atom } from "orca";
var modelAtom = atom(null);
var tabAtom = atom("tab", "tickets", { persist: "plugin" });
var openEpicsAtom = atom("open-epics", {}, { persist: "plugin" });
var openTicketsAtom = atom("open-tickets", {}, { persist: "plugin" });
var startOpenAtom = atom(false);

// src/panel/shell.tsx
import { Fragment, jsx as jsx3, jsxs } from "orca/jsx-runtime";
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
function GoTo({ epic, ticket, button }) {
  const label = `Go to #${ticket.number}`;
  return button ? /* @__PURE__ */ jsx3(Button2, { size: "xs", variant: "outline", onPress: () => goTo(epic, ticket), children: label }) : /* @__PURE__ */ jsx3(Link, { onPress: () => goTo(epic, ticket), children: label });
}
function Alerts({ epics, now }) {
  const many = epics.length > 1;
  const { asks, failed } = callouts(epics);
  const where = (e) => many ? ` \xB7 in #${numberOf(e.id)}` : "";
  return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
    asks.map(({ epic, ticket }) => /* @__PURE__ */ jsx3(Callout, { tone: "warning", icon: "warning", title: many ? `#${ticket.number} ${ticket.title}${where(epic)}` : `#${ticket.number} needs you`, children: /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
      many && /* @__PURE__ */ jsx3(Text3, { muted: true, size: "xs", children: askedLine(ticket, now) ?? "" }),
      many && /* @__PURE__ */ jsx3(Text3, { size: "xs", children: clamp(ticket.question?.text ?? "") }),
      /* @__PURE__ */ jsx3(GoTo, { epic, ticket, button: many })
    ] }) }, ticket.id)),
    failed.map(({ epic, ticket }) => /* @__PURE__ */ jsx3(Callout, { tone: "danger", icon: "error", title: `#${ticket.number} failed${where(epic)}`, children: /* @__PURE__ */ jsx3(GoTo, { epic, ticket, button: false }) }, ticket.id))
  ] });
}
function Tickets({ epic, now }) {
  const openTickets = read(openTicketsAtom);
  return /* @__PURE__ */ jsx3(Stack, { gap: "sm", children: [...epic.tickets].sort((a, b) => a.number - b.number).map((t) => /* @__PURE__ */ jsx3(TicketRow, { ticket: t, epic, now, open: openTickets[t.id] ?? false, onOpenChange: (o) => update(openTicketsAtom, (m) => ({ ...m, [t.id]: o })) }, t.id)) });
}
function Group({ epic, index, now }) {
  const open = read(openEpicsAtom)[epic.id] ?? index === 0;
  return /* @__PURE__ */ jsx3(Collapsible, { title: epicTitle(epic), description: `${mergedLine(epic)} \xB7 ${lanesLine(epic)}`, open, onChange: (o) => update(openEpicsAtom, (m) => ({ ...m, [epic.id]: o })), children: isFirstLoad(epic) ? loading(epic) : /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
    /* @__PURE__ */ jsx3(Progress, { label: mergedLine(epic), value: percent(epic) }),
    /* @__PURE__ */ jsx3(Tickets, { epic, now })
  ] }) });
}
function TicketsTab({ epics, now }) {
  if (epics.length === 1) return /* @__PURE__ */ jsx3(Tickets, { epic: epics[0], now });
  return /* @__PURE__ */ jsx3(Stack, { gap: "sm", children: epics.map((e, i) => /* @__PURE__ */ jsx3(Group, { epic: e, index: i, now }, e.id)) });
}
function LanesTab({ epics, now }) {
  return /* @__PURE__ */ jsx3(Stack, { gap: "md", children: epics.map((epic, i) => {
    const { cards, queued } = lanesOf(epic);
    return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
      i > 0 && /* @__PURE__ */ jsx3(Separator, {}),
      /* @__PURE__ */ jsx3(Text3, { weight: "semibold", children: epicTitle(epic) }),
      /* @__PURE__ */ jsx3(Text3, { muted: true, size: "xs", children: `${mergedLine(epic)} \xB7 ${lanesLine(epic)}` }),
      cards.map((t) => /* @__PURE__ */ jsx3(Card2, { title: `#${t.number} ${t.title}`, description: profileLine(t.profile), children: /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
        /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", wrap: true, children: [
          /* @__PURE__ */ jsx3(Badge, { tone: stateTone(t.state), children: t.state }),
          /* @__PURE__ */ jsx3(Text3, { muted: true, size: "xs", children: laneStateLine(t, now) ?? "" })
        ] }),
        /* @__PURE__ */ jsxs(Row, { gap: "md", wrap: true, children: [
          /* @__PURE__ */ jsx3(Link, { href: t.url, children: `#${t.number} on GitHub` }),
          t.hasSession && /* @__PURE__ */ jsx3(Link, { onPress: () => void plugin.request("session.open", { kind: "lane", ticketId: t.id }), children: "Open lane session" })
        ] })
      ] }) }, t.id)),
      queued.map((t) => /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", wrap: true, children: [
        /* @__PURE__ */ jsx3(Badge, { tone: "neutral", children: "Queued" }),
        /* @__PURE__ */ jsx3(Link, { href: t.url, children: `#${t.number}` }),
        /* @__PURE__ */ jsx3(Text3, { muted: true, size: "xs", children: "starts when a lane is free" })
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
    const line = eventLine(ev);
    return /* @__PURE__ */ jsx3(ListItem, { icon: line.icon, title: line.title, children: /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", wrap: true, children: [
      t && /* @__PURE__ */ jsx3(Link, { href: t.url, children: `#${t.number}` }),
      line.pr && /* @__PURE__ */ jsx3(Link, { href: line.pr.url, children: `PR #${line.pr.number}` }),
      /* @__PURE__ */ jsx3(Link, { href: model.epics.find((e) => e.id === ev.epicId)?.url, children: `#${numberOf(ev.epicId)}` }),
      /* @__PURE__ */ jsx3(RelativeTime, { at: Date.parse(ev.at), muted: true }),
      ev.type === "Needs you" && t?.state === "Needs you" && /* @__PURE__ */ jsx3(Badge, { tone: "warning", children: "Needs you" })
    ] }) }, `${ev.at}-${ev.type}-${ev.ticketId ?? ev.epicId}-${i}`);
  }) });
}
function useStart(epics) {
  return { runningEpicIds: epics.map((e) => e.id), open: read(startOpenAtom), onOpenChange: (o) => set(startOpenAtom, o) };
}
function Badges({ epics }) {
  const sum = totals(epics);
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    sum.needsYou > 0 && /* @__PURE__ */ jsx3(Badge, { tone: "warning", children: `${sum.needsYou} needs you` }),
    sum.failed > 0 && /* @__PURE__ */ jsx3(Badge, { tone: "danger", children: `${sum.failed} failed` })
  ] });
}
function Header({ epics }) {
  const start = useStart(epics);
  const [one] = epics;
  if (epics.length > 1) {
    return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
      /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", wrap: true, children: [
        /* @__PURE__ */ jsx3(Heading, { level: 3, children: `${epics.length} epics` }),
        /* @__PURE__ */ jsx3(Badges, { epics })
      ] }),
      /* @__PURE__ */ jsx3(StartEpic, { ...start, placement: "button" })
    ] });
  }
  return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
    /* @__PURE__ */ jsx3(Heading, { level: 3, children: epicTitle(one) }),
    /* @__PURE__ */ jsx3(Link, { href: one.url, children: `#${numberOf(one.id)} on GitHub` }),
    !isFirstLoad(one) && /* @__PURE__ */ jsx3(Progress, { label: mergedLine(one), value: percent(one) }),
    !isFirstLoad(one) && /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx3(Badges, { epics }),
      /* @__PURE__ */ jsx3(Text3, { muted: true, size: "xs", children: lanesLine(one) }),
      /* @__PURE__ */ jsx3(StartEpic, { ...start, placement: "button" })
    ] })
  ] });
}
function Shell() {
  const model = read(modelAtom);
  const tab = read(tabAtom);
  const start = useStart(model?.epics ?? []);
  const now = Date.now();
  if (!model) return /* @__PURE__ */ jsx3(Spinner, { label: "Loading", labelHidden: true });
  if (model.epics.length === 0) return /* @__PURE__ */ jsx3(StartEpic, { ...start, placement: "panel" });
  const epics = [...model.epics].sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
  if (epics.length === 1 && isFirstLoad(epics[0])) {
    return /* @__PURE__ */ jsxs(Stack, { gap: "md", children: [
      /* @__PURE__ */ jsx3(Header, { epics }),
      loading(epics[0])
    ] });
  }
  return /* @__PURE__ */ jsxs(Stack, { gap: "md", children: [
    /* @__PURE__ */ jsx3(Header, { epics }),
    /* @__PURE__ */ jsx3(StartEpic, { ...start, placement: "form" }),
    /* @__PURE__ */ jsxs(Tabs, { label: "Panel", value: tab, onChange: (v) => set(tabAtom, v), children: [
      /* @__PURE__ */ jsx3(Tab, { value: "tickets", label: "Tickets" }),
      /* @__PURE__ */ jsx3(Tab, { value: "lanes", label: "Lanes" }),
      /* @__PURE__ */ jsx3(Tab, { value: "activity", label: "Activity" })
    ] }),
    tab === "tickets" && /* @__PURE__ */ jsxs(Stack, { gap: "md", children: [
      /* @__PURE__ */ jsx3(Alerts, { epics, now }),
      /* @__PURE__ */ jsx3(TicketsTab, { epics, now })
    ] }),
    tab === "lanes" && /* @__PURE__ */ jsx3(LanesTab, { epics, now }),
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
