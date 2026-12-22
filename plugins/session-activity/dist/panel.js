// src/panel.tsx
import { plugin as plugin9, set as set6 } from "orca";

// src/panel/reply-box.tsx
import { Box, Button, Callout, Link, RelativeTime, Row, Spinner, Stack, Text, Textarea, plugin, read, update } from "orca";

// src/model/label.ts
var labelOf = (id) => {
  const i = id.lastIndexOf("#");
  return i < 0 ? id : id.slice(i);
};

// src/model/count.ts
function countEpic(tickets, cap2) {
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
    cap: cap2
  };
}

// src/panel/reply-box/derive.ts
var SENDING_STALE_MS = 6e4;
var SENT_SHOWN_MS = 10 * 6e4;
function currentOf(ticket, rec) {
  const asked = ticket.state === "Needs you" ? ticket.question : null;
  return rec && (!asked || rec.askedAt === asked.askedAt) ? rec : void 0;
}
function modeOf(ticket, rec, now) {
  const asked = ticket.state === "Needs you" ? ticket.question : null;
  const current = currentOf(ticket, rec);
  if (current?.status === "sent" && now - current.at < SENT_SHOWN_MS && (ticket.state === "Running" || asked)) return "sent";
  if (!asked) return "none";
  if (!asked.replySupported) return "fallback";
  if (!current || current.status === "draft") return "rest";
  if (current.status === "sending") return now - current.at > SENDING_STALE_MS ? "rest" : "sending";
  return current.status === "sent" ? "rest" : current.status;
}
function answered(model, ticketId, askedAt) {
  const open3 = (t) => t.id === ticketId && t.state === "Needs you" && t.question?.askedAt === askedAt;
  return {
    ...model,
    runs: model.runs.map((r) => open3(r) ? { ...r, state: "Running", question: null } : r),
    epics: model.epics.map((epic) => {
      if (!epic.tickets.some(open3)) return epic;
      const tickets = epic.tickets.map((t) => open3(t) ? { ...t, state: "Running", question: null } : t);
      return { ...epic, tickets, counts: countEpic(tickets, epic.counts.cap) };
    })
  };
}
function pruned(replies, model, now) {
  const tickets = new Map([...model.epics.flatMap((e) => e.tickets), ...model.runs].map((t) => [t.id, t]));
  const keep = Object.entries(replies).filter(([id, rec]) => {
    const t = tickets.get(id);
    return rec.status !== "sent" || t && modeOf(t, rec, now) === "sent";
  });
  return keep.length === Object.keys(replies).length ? replies : Object.fromEntries(keep);
}

// src/panel/reply-box/state.ts
import { atom } from "orca";
var repliesAtom = atom("replies", {}, { persist: "plugin" });

// src/panel/shell-state.ts
import { atom as atom2 } from "orca";
var modelAtom = atom2(null);
var tabAtom = atom2("tab", "tickets", { persist: "plugin" });
var openEpicsAtom = atom2("open-epics", {}, { persist: "plugin" });
var openTicketsAtom = atom2("open-tickets", {}, { persist: "plugin" });
var openClosedAtom = atom2("open-closed", {}, { persist: "plugin" });
var openDetailsAtom = atom2("open-details", {}, { persist: "plugin" });
var openLanesAtom = atom2("open-lanes", {}, { persist: "plugin" });
var startOpenAtom = atom2(false);
var openRunsAtom = atom2("open-runs", {}, { persist: "plugin" });
var openStepsAtom = atom2("open-steps", {}, { persist: "plugin" });
var moreRunsAtom = atom2(false);

// src/panel/reply-box.tsx
import { jsx, jsxs } from "orca/jsx-runtime";
var put = (id, rec) => update(repliesAtom, (m) => ({ ...m, [id]: rec }));
var pruneReplies = (model) => update(repliesAtom, (m) => pruned(m, model, Date.now()));
var latest = /* @__PURE__ */ new Map();
async function send(ticket, text, run = false) {
  const asked = ticket.question?.askedAt ?? "";
  const token = Date.now();
  const rec = (status) => ({ status, text, at: token, askedAt: asked });
  latest.set(ticket.id, token);
  if (!text.trim()) return put(ticket.id, rec("empty"));
  put(ticket.id, rec("sending"));
  const result = await plugin.request("reply.send", run ? { runId: ticket.id, text } : { ticketId: ticket.id, text }).catch(() => ({ sent: false, reason: "" }));
  if (latest.get(ticket.id) !== token) return;
  if (!result.sent) return put(ticket.id, rec("failed"));
  put(ticket.id, rec("sent"));
  update(modelAtom, (m) => m ? answered(m, ticket.id, asked) : m);
}
var draft = (id, value, askedAt) => {
  latest.delete(id);
  put(id, { status: "draft", text: value, at: Date.now(), askedAt });
};
function ReplyBox({ ticket, epic, now }) {
  const rec = read(repliesAtom)[ticket.id];
  const mode = modeOf(ticket, rec, now);
  if (mode === "none") return null;
  const text = currentOf(ticket, rec)?.text ?? "";
  const openSession = epic.hasOrchestrator ? () => void plugin.request("session.open", { kind: "orchestrator", epicId: epic.id }) : null;
  if (mode === "sent") {
    return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
      /* @__PURE__ */ jsx(Callout, { tone: "success", icon: "check", title: `Reply sent. ${labelOf(ticket.id)} is running again.` }),
      /* @__PURE__ */ jsxs(Row, { gap: "xs", align: "center", wrap: true, children: [
        /* @__PURE__ */ jsx(Text, { size: "xs", children: `Your reply: ${text}` }),
        /* @__PURE__ */ jsx(RelativeTime, { at: currentOf(ticket, rec)?.at ?? now, muted: true })
      ] })
    ] });
  }
  const question = /* @__PURE__ */ jsx(Callout, { tone: "warning", icon: "warning", title: ticket.question?.text ?? "" });
  if (mode === "fallback") {
    return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
      question,
      /* @__PURE__ */ jsx(Callout, { tone: "neutral", icon: "info", title: "You can reply in the orchestrator session." }),
      openSession && /* @__PURE__ */ jsx(Button, { variant: "outline", onPress: openSession, children: "Open orchestrator session" })
    ] });
  }
  const sending = mode === "sending";
  return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
    question,
    mode === "failed" && /* @__PURE__ */ jsx(Callout, { tone: "danger", icon: "error", title: "Reply not sent. The orchestrator session didn't respond." }),
    /* @__PURE__ */ jsx(
      Textarea,
      {
        label: `Reply to ${labelOf(ticket.id)}`,
        rows: 3,
        value: text,
        disabled: sending,
        invalid: mode === "empty",
        onChange: (value) => draft(ticket.id, value, ticket.question?.askedAt ?? "")
      }
    ),
    mode === "empty" && /* @__PURE__ */ jsx(Text, { size: "xs", tone: "danger", children: "Write a reply first" }),
    /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", wrap: true, children: [
      sending && /* @__PURE__ */ jsx(Spinner, { label: "Sending\u2026", labelHidden: true }),
      /* @__PURE__ */ jsx(Button, { size: "sm", disabled: sending, onPress: () => void send(ticket, text), children: sending ? "Sending\u2026" : mode === "failed" ? "Try again" : "Send reply" }),
      openSession && /* @__PURE__ */ jsx(Box, { paddingY: "xs", children: /* @__PURE__ */ jsx(Link, { onPress: openSession, children: "Open orchestrator session" }) })
    ] })
  ] });
}

// src/panel/shell.tsx
import { Badge as Badge7, Button as Button5, Callout as Callout6, Collapsible as Collapsible5, Heading, Link as Link6, Progress as Progress4, Row as Row10, Spinner as Spinner3, Stack as Stack9, Tab as Tab2, Tabs as Tabs2, Text as Text13, plugin as plugin8, read as read9, set as set5, update as update9 } from "orca";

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

// src/panel/epic-end.tsx
import { Button as Button2, Callout as Callout2, Row as Row3, Stack as Stack3, Text as Text4, plugin as plugin4, set } from "orca";

// src/panel/lane-link.tsx
import { Link as Link2, Row as Row2, Stack as Stack2, Text as Text2, atom as atom3, plugin as plugin2, read as read2, update as update2 } from "orca";
import { jsx as jsx2, jsxs as jsxs2 } from "orca/jsx-runtime";
var laneErrorAtom = atom3({});
var setError = (id, reason) => update2(laneErrorAtom, (m) => {
  const { [id]: _, ...rest } = m;
  return reason === null ? rest : { ...rest, [id]: reason };
});
async function open(key, input, failed2) {
  try {
    const answer = await plugin2.request("session.open", input);
    setError(key, answer.opened ? null : answer.reason || failed2);
  } catch {
    setError(key, failed2);
  }
}
function SessionLink({ input, place, label }) {
  const key = `${place}:${input.ticketId ?? input.runId ?? input.workspaceId ?? input.epicId}:${input.laneId ?? ""}`;
  const error = read2(laneErrorAtom)[key];
  const failed2 = `Couldn't open the ${input.kind === "lane" ? "lane " : ""}session.`;
  return /* @__PURE__ */ jsxs2(Stack2, { gap: "xs", children: [
    /* @__PURE__ */ jsx2(Row2, { children: /* @__PURE__ */ jsx2(Link2, { onPress: () => void open(key, input, failed2), children: label }) }),
    error && /* @__PURE__ */ jsx2(Text2, { size: "xs", tone: "warning", children: error })
  ] });
}
var LaneLink = ({ ticketId, place }) => /* @__PURE__ */ jsx2(SessionLink, { input: { kind: "lane", ticketId }, place, label: "Open lane session" });

// src/panel/shell-derive.ts
var numberOf = (id) => id.slice(id.lastIndexOf("#") + 1);
var epicTitle = (e) => e.title && e.title !== e.id ? `${labelOf(e.id)} ${e.title}` : labelOf(e.id);
var trackerName = (e) => e.source.kind === "jira" ? "Jira" : "GitHub";
var sourceName = (s) => ({ orca: "Orca", jira: "Jira", github: "GitHub" })[s ?? "github"];
var FOLDED = { done: "done", failed: "ended", stopped: "stopped" };
var foldedTitle = (e) => FOLDED[e.end] ? `${epicTitle(e)} \xB7 ${FOLDED[e.end]}` : epicTitle(e);
var openTitle = (e) => [labelOf(e.id), FOLDED[e.end]].filter(Boolean).join(" \xB7 ");
var finishedLast = (epics) => [...epics.filter((e) => e.end === "running"), ...epics.filter((e) => e.end !== "running")];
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
var stateTone = (s) => ({ "Needs you": "warning", Failed: "danger", Stuck: "warning", Merged: "success", Canceled: "neutral", "Merge-ready": "success", Running: "accent", "In review": "accent", "PR open": "accent", Queued: "neutral", Blocked: "neutral", Unknown: "neutral" })[s];
var STUCK_MS = 30 * 6e4;
function laneLine(t, now) {
  if (t.state === "Needs you") return { text: "keeps its lane while it waits", tone: void 0 };
  if (!t.lastActivityAt) return null;
  return { text: `last activity ${ago(t.lastActivityAt, now)} ago`, tone: now - Date.parse(t.lastActivityAt) >= STUCK_MS ? "warning" : void 0 };
}
var lanesInUse = ({ inUse, cap: cap2 }) => `${inUse} of ${cap2} lanes in use`;
function foldedAsks(epics, openTickets, openEpics, onTickets = true) {
  const grouped = epics.length > 1;
  return epics.flatMap((e, i) => e.tickets.filter((t) => t.state === "Needs you").map((t) => !onTickets || !openTickets[t.id] || grouped && !(openEpics[e.id] ?? i === 0))).filter(Boolean).length;
}
function eventLine(ev) {
  const d = ev.detail;
  const id = ev.ticketId ? `${labelOf(ev.ticketId)} ` : "";
  switch (ev.type) {
    case "Reviewer verdict": {
      const v = d?.verdict;
      if (v?.state === "changes requested") return `${id}Reviewer: Changes requested (${v.findings ?? 0})`;
      return `${id}Reviewer: ${v?.state === "approved" ? "Approved" : "Reviewing"}`;
    }
    case "Failed after retry":
      return `${id}Failed after Retry ${d?.retry?.count ?? 1} of ${d?.retry?.max ?? 1}`;
    case "PR opened":
      if (!d?.pr) return `${id}PR opened`;
      return id ? `PR #${d.pr.number} opened for ${id.trim()}` : `PR #${d.pr.number} opened`;
    case "Merged":
      return `${id}Merged${d?.pr ? ` (PR #${d.pr.number})` : ""}`;
    case "Canceled":
      return `${id}Canceled`;
    case "Needs you":
      return id ? `${id}needs you` : `Epic ${labelOf(ev.epicId)} needs you`;
    case "Lane started":
      return `${id}Lane started`;
    case "Epic started":
      return `Epic ${labelOf(ev.epicId)} started`;
  }
}
function runEventLine(ev) {
  switch (ev.type) {
    case "Step done":
    case "Step started":
      return `${ev.type}: ${ev.step ?? ""}`;
    case "Split into lanes":
      return `Split into ${ev.lanes ?? 2} lanes`;
    case "Done":
      return ev.pr ? `Done: PR #${ev.pr.number} merged` : "Done";
    default:
      return ev.type;
  }
}

// src/panel/web-link.tsx
import { Link as Link3, Text as Text3, atom as atom4, plugin as plugin3, read as read3, update as update3 } from "orca";
import { Fragment, jsx as jsx3, jsxs as jsxs3 } from "orca/jsx-runtime";
var failedAtom = atom4({});
var pending = /* @__PURE__ */ new Set();
async function open2(url) {
  if (pending.has(url)) return;
  pending.add(url);
  const reason = await plugin3.request("link.open", { url }).then((answer) => answer.opened ? null : answer.reason, (e) => e instanceof Error ? e.message : String(e));
  pending.delete(url);
  if (reason !== null) update3(failedAtom, (m) => ({ ...m, [url]: reason }));
}
function WebLink({ href, children }) {
  const reason = read3(failedAtom)[href];
  if (reason === void 0) return /* @__PURE__ */ jsx3(Link3, { onPress: () => void open2(href), children });
  return /* @__PURE__ */ jsxs3(Fragment, { children: [
    /* @__PURE__ */ jsx3(Link3, { href, children }),
    /* @__PURE__ */ jsx3(Text3, { size: "xs", tone: "warning", children: `Orca couldn't open it (${reason}). Press again for your browser.` })
  ] });
}

// src/panel/epic-end.tsx
import { jsx as jsx4, jsxs as jsxs4 } from "orca/jsx-runtime";
var settle = (p) => p.catch(() => void 0);
var remove = (epic) => settle(plugin4.request("epic.remove", { epicId: epic.id }).then(() => plugin4.request("epics.get", {})).then((m) => set(modelAtom, m)));
var tryAgain = () => settle(plugin4.request("epics.refresh", {}).then((m) => set(modelAtom, m)));
var prs = (n) => `${n} PR${n === 1 ? "" : "s"}`;
function Remove({ epic }) {
  return /* @__PURE__ */ jsxs4(Row3, { gap: "sm", align: "center", wrap: true, children: [
    /* @__PURE__ */ jsx4(Button2, { size: "xs", variant: "outline", onPress: () => void remove(epic), children: "Remove from panel" }),
    /* @__PURE__ */ jsx4(Text4, { muted: true, size: "xs", children: `This doesn't change the epic in ${trackerName(epic)}.` })
  ] });
}
function EpicEnd({ epic }) {
  const n = labelOf(epic.id);
  const { merged: merged2, total } = epic.counts;
  switch (epic.end) {
    case "done":
      return /* @__PURE__ */ jsx4(Callout2, { tone: "success", icon: "check", title: `${n} is done. All ${total} tickets are merged.`, children: /* @__PURE__ */ jsx4(Remove, { epic }) });
    case "merge-ready":
      return /* @__PURE__ */ jsx4(Callout2, { tone: "neutral", icon: "info", title: `${n} is ready to merge. Merge the ${prs(epic.mergeReadyPrs.length)} and the orchestrator closes the epic.`, children: /* @__PURE__ */ jsxs4(Stack3, { gap: "xs", children: [
        /* @__PURE__ */ jsx4(Row3, { gap: "md", wrap: true, children: epic.mergeReadyPrs.map((pr) => /* @__PURE__ */ jsx4(WebLink, { href: pr.url, children: `PR #${pr.number} \xB7 ${labelOf(pr.ticketId)}` }, pr.number)) }),
        /* @__PURE__ */ jsx4(Remove, { epic })
      ] }) });
    case "failed": {
      const ticket = epic.tickets.find((t) => t.id === epic.failed?.ticketId);
      const pr = ticket?.prs[0];
      return /* @__PURE__ */ jsx4(Callout2, { tone: "warning", icon: "warning", title: `${n} ended: ${merged2} of ${total} merged${ticket ? `, ${labelOf(ticket.id)} failed` : ""}.`, children: /* @__PURE__ */ jsxs4(Stack3, { gap: "xs", children: [
        (ticket?.hasSession || pr) && /* @__PURE__ */ jsxs4(Row3, { gap: "md", wrap: true, children: [
          ticket?.hasSession && /* @__PURE__ */ jsx4(LaneLink, { ticketId: ticket.id, place: "end" }),
          pr && /* @__PURE__ */ jsx4(WebLink, { href: pr.url, children: `PR #${pr.number}` })
        ] }),
        /* @__PURE__ */ jsx4(Remove, { epic })
      ] }) });
    }
    case "stopped":
      return /* @__PURE__ */ jsx4(Callout2, { tone: "warning", icon: "warning", title: `${n} stopped: ${merged2} of ${total} merged. The orchestrator is no longer running.`, children: /* @__PURE__ */ jsx4(Remove, { epic }) });
    default:
      return null;
  }
}
function WorkReadError({ model, now }) {
  if (!model.workspacesError || [...model.epics, ...model.runs].some((x) => x.readError)) return null;
  const at = model.workspacesError.lastReadAt;
  return /* @__PURE__ */ jsx4(Callout2, { tone: "warning", icon: "warning", title: `Couldn't reach Orca.${at ? ` Showing data from ${ago(at, now)} ago.` : ""}`, children: /* @__PURE__ */ jsx4(Button2, { size: "xs", variant: "outline", onPress: () => void tryAgain(), children: "Try again" }) });
}
function ReadError({ epics, now }) {
  const failing = epics.filter((e) => e.readError);
  if (!failing.length) return null;
  const source = sourceName(failing[0].readError?.source);
  const reads = failing.map((e) => e.lastReadAt).filter((t) => t !== null).sort();
  const age = reads.length ? ` Showing data from ${ago(reads[0], now)} ago.` : "";
  return /* @__PURE__ */ jsx4(Callout2, { tone: "warning", icon: "warning", title: `Couldn't reach ${source}.${age}`, children: /* @__PURE__ */ jsx4(Button2, { size: "xs", variant: "outline", onPress: () => void tryAgain(), children: "Try again" }) });
}

// src/panel/start-epic.tsx
import { Box as Box2, Button as Button3, Callout as Callout3, Field, Row as Row4, Select, Spinner as Spinner2, Stack as Stack4, Tab, Tabs, Text as Text5, Textarea as Textarea2, read as read4, set as set3 } from "orca";

// src/panel/start-epic/state.ts
import { atom as atom5, plugin as plugin5, set as set2, update as update4 } from "orca";
var blank = { open: false, tab: "epic", epicId: "", issueId: "", text: "", notes: "", phase: "idle", error: "" };
var formAtom = atom5("start-form", blank, { persist: "plugin" });
var tabOf = (f) => f.tab ?? "epic";
var listAtom = atom5(null);
var issuesAtom = atom5(null);
var skillAtom = atom5(void 0);
var STARTING_MS = 12e4;
var failed = (e) => ({ error: "failed", reason: e instanceof Error ? e.message : String(e) });
var settled = (running, id) => update4(formAtom, (f) => f.phase === "starting" && running.includes(id(f) ?? "") ? blank : f);
function loadEpics() {
  set2(listAtom, null);
  plugin5.request("epics.open", {}).then(
    (out) => {
      set2(listAtom, out);
      if ("running" in out) settled(out.running, (f) => tabOf(f) === "epic" ? f.epicId : void 0);
    },
    (e) => set2(listAtom, failed(e))
  );
}
function loadIssues() {
  set2(issuesAtom, null);
  plugin5.request("issues.open", {}).then(
    (out) => {
      set2(issuesAtom, out);
      if ("running" in out) settled(out.running, (f) => tabOf(f) === "issue" ? f.issueId : void 0);
    },
    (e) => set2(issuesAtom, failed(e))
  );
}
function loadList() {
  loadEpics();
  loadIssues();
}
function setupStartEpic(ctx) {
  update4(formAtom, (f) => f.phase === "starting" && f.since !== void 0 && Date.now() - f.since > STARTING_MS ? { ...f, phase: "idle" } : f);
  ctx.subscriptions.push(
    plugin5.on(
      "epics.changed",
      (model) => update4(formAtom, (f) => {
        if (f.phase !== "starting" && f.phase !== "error") return f;
        const tab = tabOf(f);
        const epicRuns = tab === "epic" && model.epics.some((e) => e.id === f.epicId && e.hasOrchestrator && e.end === "running");
        const issueRuns = tab === "issue" && (model.runs ?? []).some((r) => r.id === f.issueId && r.hasSession);
        return epicRuns || issueRuns ? blank : f;
      })
    )
  );
  loadList();
  plugin5.request("settings.skill", {}).then(
    (out) => ctx.signal.aborted || set2(skillAtom, out.skill),
    () => ctx.signal.aborted || set2(skillAtom, null)
  );
}
var inflight = 0;
var lastSince = 0;
var resetStart = () => void (inflight = 0);
function requestOf(f, picked) {
  const notes = f.notes.trim() ? { notes: f.notes.trim() } : {};
  switch (tabOf(f)) {
    case "epic":
      return picked ? () => plugin5.request("epic.start", { epicId: picked, ...notes }, { timeoutMs: STARTING_MS }) : null;
    case "issue":
      return picked ? () => plugin5.request("run.start", { kind: "issue", issueId: picked, ...notes }, { timeoutMs: STARTING_MS }) : null;
    case "task": {
      const text = (f.text ?? "").trim();
      return text ? () => plugin5.request("run.start", { kind: "task", text, ...notes }, { timeoutMs: STARTING_MS }) : null;
    }
  }
}
async function startEpic(f, picked, onOpenChange) {
  if (inflight) return;
  const go = requestOf(f, picked);
  if (!go) return void set2(formAtom, { ...f, phase: "nopick" });
  const tab = tabOf(f);
  const pick = tab === "epic" ? { epicId: picked } : tab === "issue" ? { issueId: picked } : {};
  const since = lastSince = Math.max(Date.now(), lastSince + 1);
  inflight = since;
  set2(formAtom, { ...f, ...pick, open: true, phase: "starting", error: "", since });
  const out = await go().catch((e) => ({ error: "launch_failed", reason: e instanceof Error ? e.message : String(e) }));
  update4(formAtom, (cur) => {
    if (cur.since !== since) return cur;
    if ("started" in out) return blank;
    const invalid = out.error === "invalid_issue" || out.error === "invalid_task";
    const error = tab === "epic" && out.error === "launch_failed" ? `The orchestrator session didn't open: ${out.reason}` : out.reason;
    return { ...f, ...pick, open: true, phase: invalid ? "invalid" : "error", error };
  });
  if (inflight !== since) return;
  inflight = 0;
  if ("started" in out) onOpenChange(false);
}

// src/panel/start-epic.tsx
import { jsx as jsx5, jsxs as jsxs5 } from "orca/jsx-runtime";
var hashes = (ids) => {
  const n = ids.map(labelOf);
  return n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
};
var NO_PICK = { epic: "Pick an epic.", issue: "Pick an issue.", task: "Describe the task." };
function StartEpic({ placement, open: open3, onOpenChange }) {
  const f = read4(formAtom);
  const isOpen = open3 || f.open;
  if (placement === "button") {
    return /* @__PURE__ */ jsx5(
      Button3,
      {
        size: "xs",
        variant: "outline",
        onPress: () => {
          if (!isOpen) loadList();
          resetStart();
          set3(formAtom, { ...blank, notes: f.notes });
          onOpenChange(!isOpen);
        },
        children: "Start"
      }
    );
  }
  if (!isOpen) return null;
  return /* @__PURE__ */ jsx5(Box2, { border: true, radius: "md", padding: "sm", children: /* @__PURE__ */ jsx5(Body, { f, onOpenChange }) });
}
function listView(kind) {
  const list = kind === "epic" ? read4(listAtom) : read4(issuesAtom);
  if (list === null) return { node: "loading" };
  if ("error" in list) return { node: list.error === "not_found" ? "missing" : "failed", reason: list.reason };
  const items = "epics" in list ? list.epics : list.issues;
  const offered = items.filter((e) => !list.running.includes(e.id));
  if (!offered.length) return { node: "none", repo: list.repo };
  const cap2 = read4(modelAtom)?.lanes.cap ?? 3;
  const runs = list.running.length ? `${hashes(list.running)} already ${list.running.length === 1 ? "runs" : "run"} in this workspace.` : "";
  return {
    kind,
    options: offered.map((e) => ({ value: e.id, label: `#${numberOf(e.id)} ${e.title}` })),
    running: list.running,
    repo: list.repo,
    helper: (picked) => {
      if (kind === "issue") return picked ? "One session works the issue and opens one PR." : void 0;
      const epic = offered.find((e) => e.id === picked);
      const line = epic ? `${epic.ticketCount} ${epic.ticketCount === 1 ? "ticket" : "tickets"}, ${cap2} at a time` : "";
      return [line, runs].filter(Boolean).join(" \xB7 ") || void 0;
    }
  };
}
var WHAT = { epic: ["epics", "an epic"], issue: ["issues", "an issue"] };
function Body({ f, onOpenChange }) {
  const tab = tabOf(f);
  const skill = read4(skillAtom);
  const cancel = () => {
    resetStart();
    set3(formAtom, blank);
    onOpenChange(false);
  };
  const cancelButton = /* @__PURE__ */ jsx5(Button3, { variant: "outline", onPress: cancel, children: "Cancel" });
  const edit = (patch) => set3(formAtom, { ...f, ...patch, phase: "idle" });
  const tabs = (
    // A tab switch resets the phase, so it must not happen while a start is in flight.
    /* @__PURE__ */ jsxs5(Tabs, { label: "Start", value: tab, onChange: (v) => f.phase === "starting" || edit({ tab: v }), children: [
      /* @__PURE__ */ jsx5(Tab, { value: "epic", label: "Epic", disabled: f.phase === "starting" }),
      /* @__PURE__ */ jsx5(Tab, { value: "issue", label: "Issue", disabled: f.phase === "starting" }),
      /* @__PURE__ */ jsx5(Tab, { value: "task", label: "Task", disabled: f.phase === "starting" })
    ] })
  );
  const list = tab === "task" ? null : listView(tab);
  if (list && "node" in list) {
    const [plural2, one] = WHAT[tab];
    const retry = tab === "epic" ? loadEpics : loadIssues;
    return /* @__PURE__ */ jsxs5(Stack4, { gap: "md", children: [
      tabs,
      list.node === "loading" && /* @__PURE__ */ jsx5(Spinner2, { label: tab === "epic" ? "Loading open epics from GitHub\u2026" : "Reading open issues from GitHub\u2026" }),
      list.node === "missing" && /* @__PURE__ */ jsx5(Text5, { children: `Install the GitHub CLI (gh) on this computer to run ${one}.` }),
      list.node === "failed" && /* @__PURE__ */ jsx5(Callout3, { tone: "danger", icon: "error", title: `Couldn't load open ${plural2} from GitHub.`, children: /* @__PURE__ */ jsxs5(Stack4, { gap: "sm", children: [
        list.reason && /* @__PURE__ */ jsx5(Text5, { size: "xs", children: list.reason }),
        /* @__PURE__ */ jsx5(Row4, { children: /* @__PURE__ */ jsx5(Button3, { onPress: retry, children: "Try again" }) })
      ] }) }),
      list.node === "none" && /* @__PURE__ */ jsx5(Text5, { children: list.repo ? `There are no open ${plural2} in ${list.repo}.` : `There are no open ${plural2} here.` }),
      /* @__PURE__ */ jsxs5(Row4, { gap: "md", align: "center", children: [
        cancelButton,
        list.node === "none" && list.repo && /* @__PURE__ */ jsx5(WebLink, { href: `https://github.com/${list.repo}`, children: "Open GitHub" })
      ] })
    ] });
  }
  const chosen = tab === "epic" ? f.epicId : f.issueId ?? "";
  const picked = list ? list.options.some((o) => o.value === chosen) ? chosen : list.options.length === 1 ? list.options[0].value : "" : "";
  const starting = f.phase === "starting";
  const fieldError = f.phase === "nopick" ? NO_PICK[tab] : f.phase === "invalid" ? f.error : void 0;
  const shownId = picked || chosen;
  const what = tab === "task" ? "the task" : `${tab === "epic" ? "epic " : ""}#${numberOf(shownId)}`;
  return /* @__PURE__ */ jsxs5(Stack4, { gap: "md", children: [
    tabs,
    list ? /* @__PURE__ */ jsx5(Field, { label: tab === "epic" ? "Epic" : "Issue", description: fieldError ? void 0 : list.helper(picked), error: fieldError, children: /* @__PURE__ */ jsx5(
      Select,
      {
        label: tab === "epic" ? "Epic" : "Issue",
        labelHidden: true,
        value: picked,
        placeholder: tab === "epic" ? "Pick an epic" : "Pick an issue",
        options: list.options,
        disabled: starting,
        onChange: (id) => edit(tab === "epic" ? { epicId: id } : { issueId: id })
      }
    ) }) : /* @__PURE__ */ jsx5(Field, { label: "Task", description: fieldError ? void 0 : "One session works the task.", error: fieldError, children: /* @__PURE__ */ jsx5(Textarea2, { label: "Task", labelHidden: true, placeholder: "What should the session do?", rows: 2, value: f.text ?? "", invalid: !!fieldError, disabled: starting, onChange: (text) => edit({ text }) }) }),
    /* @__PURE__ */ jsx5(Textarea2, { label: "Notes (optional)", placeholder: tab === "epic" ? "Anything the orchestrator should know" : "Anything the session should know", rows: 3, value: f.notes, disabled: starting, onChange: (notes) => edit({ notes }) }),
    tab === "epic" && skill === null && /* @__PURE__ */ jsx5(Text5, { muted: true, size: "xs", children: "Skill: none (set one in the plugin settings)" }),
    starting && /* @__PURE__ */ jsxs5(Stack4, { gap: "xs", children: [
      /* @__PURE__ */ jsx5(Spinner2, { label: tab === "task" ? "Starting the task\u2026" : `Starting ${what}\u2026` }),
      /* @__PURE__ */ jsx5(Text5, { muted: true, size: "xs", children: tab === "epic" ? "Opening the orchestrator session" : "Opening the session" }),
      /* @__PURE__ */ jsx5(Button3, { variant: "outline", onPress: cancel, children: "Cancel" })
    ] }),
    f.phase === "error" && // Start below stays the retry (§11b), so the Callout holds only the reason.
    /* @__PURE__ */ jsx5(Callout3, { tone: "danger", icon: "error", title: `Couldn't start ${tab === "task" ? "the task" : `#${numberOf(shownId)}`}.`, children: /* @__PURE__ */ jsx5(Text5, { size: "xs", children: f.error }) }),
    !starting && /* @__PURE__ */ jsxs5(Row4, { gap: "sm", wrap: true, children: [
      /* @__PURE__ */ jsx5(Button3, { variant: "solid", onPress: () => void startEpic(f, picked, onOpenChange), children: "Start" }),
      cancelButton
    ] })
  ] });
}

// src/panel/ticket-row.tsx
import { Badge as Badge3, Box as Box4, Collapsible as Collapsible2, KeyValue, List as List2, ListItem as ListItem2, Progress as Progress2, Row as Row6, Stack as Stack6, Text as Text9, read as read6, update as update6 } from "orca";

// src/panel/run-card/derive.ts
var title = (r) => r.kind === "issue" ? `#${r.number} ${r.title}` : r.title;
var openTitle2 = (r) => r.kind === "issue" ? `#${r.number}` : "Task";
var laneName = (r, l) => r.kind === "issue" ? `#${r.number} \xB7 ${l.title}` : l.title;
var plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
var TONE = {
  Running: "accent",
  "PR open": "accent",
  "In review": "accent",
  "Merge-ready": "success",
  Merged: "success",
  Done: "success",
  Canceled: "neutral",
  "Needs you": "warning",
  Stuck: "warning",
  Stopped: "warning",
  Failed: "danger"
};
var badgeOf = (r) => ({ text: r.state === "Merged" ? "Done" : r.state, tone: TONE[r.state] });
var finished = (r) => r.state === "Merged" || r.state === "Done" || r.state === "Canceled";
var merged = (r) => finished(r) ? r.prs.find((p) => p.state === "Merged") : void 0;
function outcomeOf(r, now) {
  const pr = merged(r);
  if (!pr) return null;
  return { pr, text: r.lastActivityAt ? `merged \xB7 ${ago(r.lastActivityAt, now)} ago` : "merged" };
}
function ageLine(r, now) {
  if (r.state === "Needs you") return r.question ? `asked ${ago(r.question.askedAt, now)} ago` : null;
  if (r.state === "Stuck" || merged(r) || !r.lastActivityAt) return null;
  const at = `${ago(r.lastActivityAt, now)} ago`;
  return ["Failed", "Stopped", "Done", "Merged", "Canceled"].includes(r.state) ? at : `active ${at}`;
}
var left = (r) => r.steps.filter((s) => s.state !== "Done").length;
function calloutOf(r, now) {
  switch (r.state) {
    case "Needs you":
      return { tone: "warning", text: r.question?.text ?? "The session is waiting for you." };
    case "Failed":
      return { tone: "danger", text: r.error ?? "The run failed." };
    case "Stuck":
      return { tone: "warning", text: `No activity for ${r.lastActivityAt ? ago(r.lastActivityAt, now) : "30 min"}.` };
    case "Stopped":
      return { tone: "warning", text: `The session ended with ${plural(left(r), "step")} left.` };
    default:
      return null;
  }
}
function stepProgress(steps, word = "steps") {
  const total = steps.filter((s) => s.state !== "Canceled").length;
  const done = steps.filter((s) => s.state === "Done").length;
  if (done === total) return { label: `All ${total} ${word} done`, value: 100, bar: false };
  return { label: `${done} of ${total} ${word} done`, value: Math.round(100 * done / total), bar: true };
}
function nextStep(steps) {
  const doing = steps.find((s) => s.state === "Doing");
  const next = steps.find((s) => s.state === "To do");
  return doing ? `Now: ${doing.title}` : next ? `Next: ${next.title}` : null;
}
function progressOf(r) {
  if (!r.steps.length || finished(r) || r.state === "Stopped") return null;
  return stepProgress(r.steps);
}
var NOW_STATES = ["Running", "PR open", "In review", "Merge-ready", "Stuck"];
function nowLine(r, now) {
  if (!NOW_STATES.includes(r.state)) return null;
  const doing = r.steps.find((s) => s.state === "Doing");
  const since = doing?.startedAt && r.state !== "Stuck" ? ` \xB7 ${ago(doing.startedAt, now)}` : "";
  const line = nextStep(r.steps);
  return line && line + since;
}
var isLoading = (r) => r.state === "Running" && !r.hasSession && !r.steps.length;
function stepNote(s, now) {
  if (s.state === "Doing") return s.startedAt ? `Started ${ago(s.startedAt, now)} ago` : null;
  if (s.state === "Failed") return null;
  return s.waitsFor.length ? `Waits for: ${s.waitsFor.join(", ")}` : null;
}
function detailsOf(r, now) {
  const session = profileLine(r.profile);
  const started = r.startedAt ? `${ago(r.startedAt, now)} ago${r.startedBy === "start" ? " by Start" : ""}` : null;
  const items = [
    r.workspace ? { label: "Workspace", value: r.workspace } : null,
    session ? { label: "Session", value: session } : null,
    started ? { label: "Started", value: started } : null
  ];
  return items.filter((i) => i !== null);
}
var removable = (r) => finished(r) || r.state === "Failed" || r.state === "Stopped";
function foldedLine(r, now) {
  const outcome = outcomeOf(r, now);
  if (outcome) return `PR #${outcome.pr.number} ${outcome.text}`;
  const parts = [r.steps.length && `${r.steps.length - left(r)} of ${r.steps.length} steps`, r.lanes.length && plural(r.lanes.length, "lane")].filter(Boolean);
  return parts.length ? parts.join(" \xB7 ") : null;
}
var sortRuns = (runs) => [...runs].sort((a, b) => ATTENTION[a.state] - ATTENTION[b.state] || (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
function epicAttention(e) {
  if (e.counts.needsYou) return ATTENTION["Needs you"];
  if (e.counts.failed) return ATTENTION.Failed;
  if (e.counts.stuck) return ATTENTION.Stuck;
  return e.end === "running" ? ATTENTION.Running : ATTENTION.Done;
}
function openRunId(runs, epics) {
  const [first] = runs;
  if (!first) return null;
  const epic = Math.min(Infinity, ...epics.map(epicAttention));
  return ATTENTION[first.state] < epic ? first.id : null;
}
var moreLine = (hidden) => `+${plural(hidden.length, "more run")} \xB7 ${badgeOf(hidden[0]).text}`;
function foldOf(choice, r, byRule) {
  if (choice === void 0 || choice === null) return byRule;
  const asks = r.state === "Needs you" || r.state === "Failed";
  if (typeof choice === "boolean") return asks || choice;
  if (r.state === "Needs you" && "askedAt" in choice) return r.question?.askedAt !== choice.askedAt || choice.open;
  return asks && choice.state !== r.state ? true : choice.open;
}
var staleLine = (r, now) => r.readError && r.lastReadAt ? `Data from ${ago(r.lastReadAt, now)} ago` : null;

// src/panel/work/derive.ts
var AGENT_TONE = { "Needs you": "warning", Working: "accent", Idle: "neutral" };
function agentLine(a, now, shown) {
  const time = a.since ? ago(a.since, now) : null;
  if (a.state === "Needs you") return time ? `Needs you for ${time}` : "Needs you";
  const head = [a.state, time].filter(Boolean).join(" ");
  return a.state === "Working" && a.title && a.title !== shown ? `${head}: ${a.title}` : head;
}
function workBadge(w) {
  if (w.agent) return { text: w.agent.state, tone: AGENT_TONE[w.agent.state] };
  if (!w.pr) return null;
  return { text: w.pr.state === "Open" ? "PR open" : w.pr.state, tone: w.pr.state === "Merged" ? "success" : "neutral" };
}
function workLine(w, now) {
  if (!w.agent) return w.lastActivityAt ? `last activity ${ago(w.lastActivityAt, now)} ago` : null;
  const others = w.agents > 1 ? `${w.agents} sessions open` : null;
  return [agentLine(w.agent, now, w.title), w.agent.step, others].filter(Boolean).join(" \xB7 ");
}
var placeLine = (w) => !w.branch || w.branch === w.name ? w.name : `${w.name} \xB7 ${w.branch}`;
var isQuiet = (w) => !w.agent || w.agent.state === "Idle" && (w.pr?.state === "Merged" || w.pr?.state === "Closed");
var RANK = { "Needs you": 0, Working: 1, Idle: 2 };
var rank = (a) => a ? RANK[a.state] : 3;
function cardsOf(workspaces) {
  const own = workspaces.filter((w) => !w.shownIn);
  const rest = own.filter((w) => !w.focused).sort((a, b) => rank(a.agent) - rank(b.agent));
  return { focused: own.find((w) => w.focused) ?? null, others: rest.filter((w) => !isQuiet(w)), quiet: rest.filter(isQuiet) };
}
var CLOSED = ["Merged", "Canceled"];
var WAITING = ["Queued", "Blocked", "Unknown"];
var busy = (t) => !!t.agent && t.agent.state !== "Idle";
function groupTickets(tickets) {
  const sorted = [...tickets].sort((a, b) => a.number - b.number);
  const closed = sorted.filter((t) => CLOSED.includes(t.state));
  const waiting = sorted.filter((t) => WAITING.includes(t.state) && !busy(t));
  const first = (t) => t.state === "Needs you" ? 0 : t.state === "Failed" || t.state === "Stuck" ? 1 : busy(t) ? 2 : 3;
  const active = sorted.filter((t) => !closed.includes(t) && !waiting.includes(t)).sort((a, b) => first(a) - first(b));
  return { active, waiting, closed };
}
var waitingLine = (waiting) => `${waiting.some((t) => t.state === "Unknown") ? "Not read" : "To do"} \xB7 ${waiting.length}`;
function closedLine(closed) {
  const n = (s) => closed.filter((t) => t.state === s).length;
  return [n("Merged") && `${n("Merged")} merged`, n("Canceled") && `${n("Canceled")} canceled`].filter(Boolean).join(" \xB7 ");
}
var workingCount = (workspaces) => workspaces.filter((w) => w.agent?.state === "Working").length;

// src/panel/ticket-row/derive.ts
var agoOf = (from, now) => {
  if (!from) return null;
  return now - Date.parse(from) < 6e4 ? "just now" : `${ago(from, now)} ago`;
};
var retryText = (t) => `Retry ${t.retry.count} of ${t.retry.max}`;
var changes = (t) => t.verdict?.findings ? `Changes requested (${t.verdict.findings})` : "Changes requested";
var reviewPr = (t) => t.prs.find((p) => p.state === "Open" || p.state === "Draft");
function reviewState(t) {
  if (t.verdict) return t.verdict.state;
  if (!["In review", "Merge-ready"].includes(t.state)) return null;
  const review = reviewPr(t)?.review;
  return review === "Changes requested" ? "changes requested" : review === "Approved" ? "approved" : null;
}
function checksText(pr) {
  const { done, total, failing, running } = pr.checks;
  if (total === 0 && !running) return null;
  if (failing > 0) return `Checks ${done}/${total} \xB7 ${failing} failing`;
  return running ? "Checks running" : `Checks ${done}/${total}`;
}
function prSegments(pr) {
  const { done, total, failing, running } = pr.checks;
  const checks = total === 0 && !running ? null : running && failing === 0 ? "Checks running" : `Checks ${done}/${total}`;
  return [
    { text: pr.state },
    ...checks ? [{ text: checks }] : [],
    ...failing > 0 ? [{ text: `${failing} ${failing === 1 ? "check" : "checks"} failing`, tone: "danger" }] : [],
    ...pr.review ? [{ text: pr.review }] : []
  ];
}
function hiddenWhenOpen(t, line) {
  if (!line) return false;
  const facts = new Set(t.prs.flatMap((pr) => prSegments(pr).filter((s) => s.text !== pr.state).map((s) => s.text)));
  return line.split(" \xB7 ").every((part) => facts.has(part));
}
var workingLine = (t, now) => t.agent?.state === "Working" ? agentLine(t.agent, now, t.title) : null;
var openLine = (t, now) => [t.status, stateLine(t, now)].filter(Boolean).join(" \xB7 ") || null;
var subtaskProgress = (t) => t.subtasks?.some((s) => s.state !== "Canceled") ? stepProgress(t.subtasks, "subtasks") : null;
var subtasksLine = (t) => t.state === "Merged" || t.state === "Canceled" ? null : subtaskProgress(t)?.label;
var foldedLine2 = (t, now) => [workingLine(t, now), openLine(t, now), subtasksLine(t)].filter(Boolean).join(" \xB7 ") || null;
function stateLine(t, now) {
  const pr = reviewPr(t);
  switch (t.state) {
    case "Unknown":
      return "its run is not read yet";
    case "Queued":
      return "starts when a lane is free";
    case "Blocked":
      return `Blocked by ${t.blockers.map((b) => `#${numberOf(b)}`).join(", ")}`;
    case "Running":
      if (t.agent?.state === "Working") return t.retry.count > 0 ? retryText(t) : null;
      if (t.retry.count > 0) return `${retryText(t)} \xB7 started ${agoOf(t.startedAt, now) ?? "just now"}`;
      return t.lastActivityAt ? `last activity ${agoOf(t.lastActivityAt, now)}` : null;
    case "Needs you":
      return `${t.question ? `asked ${agoOf(t.question.askedAt, now)} \xB7 ` : ""}keeps its lane while it waits`;
    case "PR open":
      if (!pr) return null;
      return pr.checks.failing > 0 || !pr.checks.running ? checksText(pr) : `${checksText(pr)} \xB7 review starts after checks`;
    case "In review":
      if (!pr) return "the lane finished \xB7 check its work";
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
    case "Canceled":
      return null;
    case "Stuck":
      return t.lastActivityAt ? `No activity for ${ago(t.lastActivityAt, now)}` : null;
  }
}
function laneValue(t) {
  switch (t.state) {
    case "Running":
    case "PR open":
      return "Running";
    case "Needs you":
      return "Needs you \xB7 keeps its lane while it waits";
    case "In review":
      if (!reviewPr(t)) return "Finished";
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
  return t.state === "PR open" ? "starts after checks" : t.state === "In review" && reviewPr(t) ? "reviewing" : null;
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

// src/panel/pr-parts.tsx
import { Text as Text6 } from "orca";
import { Fragment as Fragment2, jsx as jsx6, jsxs as jsxs6 } from "orca/jsx-runtime";
function PrParts({ pr, checksOnly = false }) {
  const parts = prSegments(pr).filter((s) => !checksOnly || s.text !== pr.state && s.text !== pr.review);
  return /* @__PURE__ */ jsxs6(Fragment2, { children: [
    /* @__PURE__ */ jsx6(WebLink, { href: pr.url, children: `PR #${pr.number}` }),
    parts.map((s) => /* @__PURE__ */ jsx6(Text6, { size: "xs", tone: s.tone, children: s.text }, s.text))
  ] });
}

// src/panel/work.tsx
import { Badge as Badge2, Box as Box3, Callout as Callout4, Collapsible, Link as Link4, Progress, Row as Row5, Stack as Stack5, Text as Text8, atom as atom6, plugin as plugin6, read as read5, update as update5 } from "orca";

// src/panel/steps.tsx
import { Badge, List, ListItem, Text as Text7 } from "orca";
import { jsx as jsx7 } from "orca/jsx-runtime";
var TONE2 = { Doing: "accent", Blocked: "neutral", Failed: "danger" };
var StepState = ({ state }) => state in TONE2 ? /* @__PURE__ */ jsx7(Badge, { tone: TONE2[state], children: state }) : /* @__PURE__ */ jsx7(Text7, { muted: true, size: "xs", children: state });
function Steps({ steps, now }) {
  return /* @__PURE__ */ jsx7(List, { label: "Steps", children: steps.map((s) => /* @__PURE__ */ jsx7(ListItem, { title: s.title, description: stepNote(s, now) ?? void 0, icon: s.state === "Done" ? "check" : void 0, children: /* @__PURE__ */ jsx7(StepState, { state: s.state }) }, s.id)) });
}

// src/panel/work.tsx
import { Fragment as Fragment3, jsx as jsx8, jsxs as jsxs7 } from "orca/jsx-runtime";
var OpenSession = ({ w }) => w.agent ? /* @__PURE__ */ jsx8(SessionLink, { input: { kind: "workspace", workspaceId: w.id }, place: "workspace", label: "Open session" }) : null;
function LinksRow({ w }) {
  if (!w.issue && !w.pr) return null;
  return /* @__PURE__ */ jsxs7(Row5, { gap: "sm", align: "center", wrap: true, children: [
    w.issue && (w.issue.url ? /* @__PURE__ */ jsx8(WebLink, { href: w.issue.url, children: w.issue.label }) : /* @__PURE__ */ jsx8(Text8, { size: "xs", children: w.issue.label })),
    w.pr && /* @__PURE__ */ jsx8(PrParts, { pr: w.pr })
  ] });
}
var notSentAtom = atom6({});
var setNotSent = (id, reason) => update5(notSentAtom, (m) => ({ ...m, [id]: reason }));
var ask = (id) => plugin6.request("steps.ask", { workspaceId: id }).then(
  (answer) => setNotSent(id, answer.sent ? null : answer.reason),
  (e) => setNotSent(id, e instanceof Error ? e.message : String(e))
);
function TodoList({ w, now }) {
  if (!w.agent) return null;
  if (!w.steps) {
    if (!w.todo || w.agent.state === "Needs you") return null;
    const asked = w.todo === "asked";
    const notSent = read5(notSentAtom)[w.id];
    return /* @__PURE__ */ jsxs7(Fragment3, { children: [
      asked && /* @__PURE__ */ jsx8(Text8, { muted: true, size: "xs", children: "Asked for a to-do list. It shows here once the session writes it." }),
      /* @__PURE__ */ jsx8(Row5, { children: /* @__PURE__ */ jsx8(Link4, { onPress: () => void ask(w.id), children: asked ? "Ask again" : "Ask for a to-do list" }) }),
      notSent && /* @__PURE__ */ jsx8(Text8, { size: "xs", tone: "warning", children: `Not sent. ${notSent}` })
    ] });
  }
  const open3 = read5(openStepsAtom)[w.id] ?? false;
  const progress = stepProgress(w.steps);
  const next = nextStep(w.steps);
  return /* @__PURE__ */ jsxs7(Fragment3, { children: [
    progress.bar ? /* @__PURE__ */ jsx8(Progress, { label: progress.label, value: progress.value }) : /* @__PURE__ */ jsx8(Text8, { size: "xs", children: progress.label }),
    next && !open3 && /* @__PURE__ */ jsx8(Text8, { size: "xs", children: next }),
    /* @__PURE__ */ jsx8(Row5, { children: /* @__PURE__ */ jsx8(Link4, { onPress: () => update5(openStepsAtom, (m) => ({ ...m, [w.id]: !open3 })), children: open3 ? "Hide steps" : `Show ${w.steps.length} steps` }) }),
    open3 && /* @__PURE__ */ jsx8(Steps, { steps: w.steps, now })
  ] });
}
function WorkCard({ w, now }) {
  const badge = workBadge(w);
  const line = workLine(w, now);
  const asks = w.agent?.state === "Needs you";
  return /* @__PURE__ */ jsx8(Box3, { border: true, radius: "md", padding: "sm", children: /* @__PURE__ */ jsxs7(Stack5, { gap: "xs", children: [
    /* @__PURE__ */ jsxs7(Row5, { gap: "sm", align: "start", wrap: true, children: [
      /* @__PURE__ */ jsx8(Box3, { grow: true, width: "0%", minWidth: 180, children: /* @__PURE__ */ jsx8(Text8, { weight: "medium", children: w.title }) }),
      badge && /* @__PURE__ */ jsx8(Badge2, { tone: badge.tone, children: badge.text })
    ] }),
    line && /* @__PURE__ */ jsx8(Text8, { size: "xs", children: line }),
    asks && /* @__PURE__ */ jsx8(Callout4, { tone: "warning", icon: "warning", title: w.agent?.message ?? "The session is waiting for you.", children: /* @__PURE__ */ jsx8(OpenSession, { w }) }),
    /* @__PURE__ */ jsx8(TodoList, { w, now }),
    /* @__PURE__ */ jsx8(LinksRow, { w }),
    /* @__PURE__ */ jsx8(Text8, { muted: true, size: "xs", children: placeLine(w) }),
    !asks && /* @__PURE__ */ jsx8(OpenSession, { w })
  ] }) });
}
function WorkList({ workspaces, now }) {
  const { focused, others, quiet } = cardsOf(workspaces);
  if (!focused && !others.length && !quiet.length) return null;
  const open3 = read5(openDetailsAtom)["quiet-workspaces"] ?? false;
  return /* @__PURE__ */ jsxs7(Stack5, { gap: "sm", children: [
    focused && /* @__PURE__ */ jsx8(WorkCard, { w: focused, now }),
    others.length > 0 && /* @__PURE__ */ jsx8(Text8, { muted: true, size: "xs", children: "Other workspaces" }),
    others.map((w) => /* @__PURE__ */ jsx8(WorkCard, { w, now }, w.id)),
    quiet.length > 0 && /* @__PURE__ */ jsx8(Collapsible, { title: `${quiet.length} idle ${quiet.length === 1 ? "workspace" : "workspaces"}`, open: open3, onChange: (o) => update5(openDetailsAtom, (m) => ({ ...m, "quiet-workspaces": o })), children: /* @__PURE__ */ jsx8(Stack5, { gap: "sm", children: quiet.map((w) => /* @__PURE__ */ jsx8(WorkCard, { w, now }, w.id)) }) })
  ] });
}
function AgentText({ agent, now, who }) {
  if (!agent) return null;
  const line = agentLine(agent, now);
  return /* @__PURE__ */ jsx8(Text8, { size: "xs", muted: agent.state === "Idle", tone: agent.state === "Needs you" ? "warning" : void 0, children: [who ? `${who}: ${line}` : line, agent.step].filter(Boolean).join(" \xB7 ") });
}

// src/panel/ticket-row.tsx
import { jsx as jsx9, jsxs as jsxs8 } from "orca/jsx-runtime";
var TITLE_MIN_WIDTH = 180;
var TITLE_BASIS = "0%";
function LinksRow2({ ticket }) {
  return /* @__PURE__ */ jsxs8(Row6, { gap: "sm", align: "center", wrap: true, children: [
    /* @__PURE__ */ jsx9(WebLink, { href: ticket.url, children: "Issue" }),
    ticket.prs.map((pr) => /* @__PURE__ */ jsx9(PrParts, { pr }, pr.number))
  ] });
}
function Blockers({ ticket, epic }) {
  if (ticket.blockers.length === 0) return null;
  return /* @__PURE__ */ jsxs8(Row6, { gap: "sm", align: "center", wrap: true, children: [
    /* @__PURE__ */ jsx9(Text9, { muted: true, size: "xs", children: "Blocked by" }),
    ticket.blockers.map((b) => /* @__PURE__ */ jsx9(WebLink, { href: issueUrl(b, epic), children: `#${numberOf(b)}` }, b))
  ] });
}
function Subtasks({ ticket }) {
  if (!ticket.subtasks) return null;
  const progress = subtaskProgress(ticket);
  return /* @__PURE__ */ jsxs8(Stack6, { gap: "xs", children: [
    progress && (progress.bar ? /* @__PURE__ */ jsx9(Progress2, { label: progress.label, value: progress.value }) : /* @__PURE__ */ jsx9(Text9, { size: "xs", children: progress.label })),
    /* @__PURE__ */ jsx9(List2, { label: "Subtasks", children: ticket.subtasks.map((s) => /* @__PURE__ */ jsx9(ListItem2, { title: `${labelOf(s.id)} ${s.title}`, description: s.status, icon: s.state === "Done" ? "check" : void 0, children: /* @__PURE__ */ jsxs8(Row6, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx9(WebLink, { href: s.url, children: "Issue" }),
      s.pr && /* @__PURE__ */ jsx9(WebLink, { href: s.pr.url, children: `PR #${s.pr.number}` }),
      /* @__PURE__ */ jsx9(StepState, { state: s.state })
    ] }) }, s.id)) })
  ] });
}
function Detail({ ticket, epic, now }) {
  const rec = read6(repliesAtom)[ticket.id];
  const items = detailItems(ticket, epic, now);
  const replied = currentOf(ticket, rec);
  if (replied && modeOf(ticket, rec, now) === "sent") {
    const at = items.findIndex((i) => i.label === "Branch");
    const sent = { label: "Reply sent", value: now - replied.at < 6e4 ? "just now" : `${ago(new Date(replied.at).toISOString(), now)} ago` };
    items.splice(at < 0 ? items.length : at, 0, sent);
  }
  const note = ticket.state !== "Failed" ? ticket.retry.firstError : null;
  const details = read6(openDetailsAtom)[ticket.id] ?? false;
  return /* @__PURE__ */ jsxs8(Stack6, { gap: "sm", children: [
    /* @__PURE__ */ jsx9(Text9, { weight: "medium", children: ticket.title }),
    /* @__PURE__ */ jsx9(AgentText, { agent: ticket.agent, now }),
    /* @__PURE__ */ jsx9(LinksRow2, { ticket }),
    /* @__PURE__ */ jsx9(Blockers, { ticket, epic }),
    /* @__PURE__ */ jsx9(Subtasks, { ticket }),
    note && /* @__PURE__ */ jsx9(Text9, { size: "xs", children: `First try failed: ${note}` }),
    ticket.state === "Failed" && ticket.error && /* @__PURE__ */ jsx9(Text9, { size: "xs", tone: "danger", children: ticket.error }),
    (ticket.state === "Failed" || ticket.state === "Stuck" || ticket.agent) && ticket.state !== "Needs you" && ticket.hasSession && /* @__PURE__ */ jsx9(LaneLink, { ticketId: ticket.id, place: "row" }),
    /* @__PURE__ */ jsx9(ReplyBox, { ticket, epic, now }),
    items.length > 0 && /* @__PURE__ */ jsx9(Collapsible2, { title: "Details", open: details, onChange: (o) => update6(openDetailsAtom, (m) => ({ ...m, [ticket.id]: o })), children: /* @__PURE__ */ jsx9(KeyValue, { label: `Ticket ${labelOf(ticket.id)}`, items }) })
  ] });
}
function TicketRow({ ticket, epic, open: open3, onOpenChange, now }) {
  const line = open3 ? openLine(ticket, now) : foldedLine2(ticket, now);
  return /* @__PURE__ */ jsxs8(Row6, { gap: "sm", align: "start", wrap: true, children: [
    /* @__PURE__ */ jsx9(Box4, { grow: true, width: TITLE_BASIS, minWidth: TITLE_MIN_WIDTH, children: /* @__PURE__ */ jsx9(Collapsible2, { title: open3 ? labelOf(ticket.id) : `${labelOf(ticket.id)} ${ticket.title}`, description: open3 && hiddenWhenOpen(ticket, line) ? void 0 : line ?? void 0, open: open3, onChange: onOpenChange, children: /* @__PURE__ */ jsx9(Detail, { ticket, epic, now }) }) }),
    /* @__PURE__ */ jsx9(Box4, { paddingY: "sm", children: /* @__PURE__ */ jsx9(Badge3, { tone: stateTone(ticket.state), children: ticket.state }) })
  ] });
}

// src/panel/activity-tab.tsx
import { Badge as Badge4, List as List3, ListItem as ListItem3, RelativeTime as RelativeTime2, Row as Row7, Text as Text10 } from "orca";

// src/model/types.ts
var isRunEvent = (e) => "runId" in e;

// src/panel/activity-tab.tsx
import { jsx as jsx10, jsxs as jsxs9 } from "orca/jsx-runtime";
var ACTIVITY_MAX = 50;
function ActivityTab({ model }) {
  const state = new Map([...model.epics.flatMap((e) => e.tickets.map((t) => [t.id, t.state])), ...model.runs.map((r) => [r.id, r.state])]);
  const runs = new Map(model.runs.map((r) => [r.id, r]));
  const events = [...model.activity].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, ACTIVITY_MAX);
  return /* @__PURE__ */ jsx10(List3, { children: events.map((ev, i) => {
    const run = isRunEvent(ev) ? runs.get(ev.runId) : void 0;
    const name = isRunEvent(ev) ? run ? shortName(run) : ev.runId.startsWith("task:") ? "task" : `#${numberOf(ev.runId)}` : labelOf(ev.epicId);
    const href = isRunEvent(ev) ? run?.url ?? void 0 : model.epics.find((e) => e.id === ev.epicId)?.url;
    const who = isRunEvent(ev) ? ev.runId : ev.ticketId;
    return /* @__PURE__ */ jsx10(ListItem3, { title: isRunEvent(ev) ? runEventLine(ev) : eventLine(ev), children: /* @__PURE__ */ jsxs9(Row7, { gap: "xs", align: "center", children: [
      /* @__PURE__ */ jsx10(RelativeTime2, { at: Date.parse(ev.at), muted: true }),
      /* @__PURE__ */ jsx10(Text10, { muted: true, size: "xs", children: "\xB7" }),
      href ? /* @__PURE__ */ jsx10(WebLink, { href, children: name }) : /* @__PURE__ */ jsx10(Text10, { muted: true, size: "xs", children: name }),
      ev.type === "Needs you" && who && state.get(who) === "Needs you" && /* @__PURE__ */ jsx10(Badge4, { tone: "warning", children: "Needs you" })
    ] }) }, `${ev.at}-${ev.type}-${who ?? (isRunEvent(ev) ? "" : ev.epicId)}-${i}`);
  }) });
}

// src/panel/lanes-tab.tsx
import { Badge as Badge5, Box as Box5, Collapsible as Collapsible3, KeyValue as KeyValue2, Row as Row8, Stack as Stack7, Text as Text11, read as read7, update as update7 } from "orca";
import { jsx as jsx11, jsxs as jsxs10 } from "orca/jsx-runtime";
function LaneFacts({ lane, now }) {
  const line = laneLine(lane, now);
  const pr = lane.prs.find((p) => p.state === "Open" || p.state === "Draft");
  if (!line && !pr) return null;
  return /* @__PURE__ */ jsxs10(Row8, { gap: "sm", align: "center", wrap: true, children: [
    line && /* @__PURE__ */ jsx11(Text11, { size: "xs", muted: !line.tone, tone: line.tone, children: line.text }),
    pr && /* @__PURE__ */ jsx11(PrParts, { pr, checksOnly: true })
  ] });
}
function LaneRow({ lane, now }) {
  const open3 = read7(openLanesAtom)[lane.key] ?? false;
  const profile = profileLine(lane.profile);
  return /* @__PURE__ */ jsxs10(Stack7, { gap: "xs", children: [
    /* @__PURE__ */ jsxs10(Row8, { gap: "sm", align: "start", wrap: true, children: [
      /* @__PURE__ */ jsx11(Box5, { grow: true, width: "0%", minWidth: 180, children: /* @__PURE__ */ jsx11(Collapsible3, { title: open3 ? lane.openTitle : lane.title, open: open3, onChange: (o) => update7(openLanesAtom, (m) => ({ ...m, [lane.key]: o })), children: /* @__PURE__ */ jsxs10(Stack7, { gap: "sm", children: [
        /* @__PURE__ */ jsx11(Text11, { weight: "medium", children: lane.full }),
        /* @__PURE__ */ jsx11(LaneFacts, { lane, now }),
        profile && /* @__PURE__ */ jsx11(KeyValue2, { items: [{ label: "Profile", value: profile }] }),
        lane.session && /* @__PURE__ */ jsx11(SessionLink, { input: lane.session, place: "lanes", label: "Open lane session" })
      ] }) }) }),
      /* @__PURE__ */ jsx11(Box5, { paddingY: "sm", children: /* @__PURE__ */ jsx11(Badge5, { tone: stateTone(lane.state), children: lane.state }) })
    ] }),
    !open3 && /* @__PURE__ */ jsx11(LaneFacts, { lane, now })
  ] });
}
var groupLine = (e) => `${labelOf(e.id)} \xB7 ${e.counts.merged} of ${e.counts.total} merged`;
function LanesTab({ epics, runs = [], lanes, now }) {
  return /* @__PURE__ */ jsxs10(Stack7, { gap: "md", children: [
    /* @__PURE__ */ jsx11(Text11, { muted: true, size: "xs", children: lanesInUse(lanes) }),
    epics.map((epic) => {
      const { cards, queued } = lanesOf(epic);
      return /* @__PURE__ */ jsxs10(Stack7, { gap: "sm", children: [
        /* @__PURE__ */ jsx11(Text11, { muted: true, size: "xs", children: groupLine(epic) }),
        cards.map((t) => /* @__PURE__ */ jsx11(LaneRow, { lane: { ...t, key: t.id, title: `${labelOf(t.id)} ${t.title}`, openTitle: labelOf(t.id), full: t.title, session: t.hasSession ? { kind: "lane", ticketId: t.id } : null }, now }, t.id)),
        queued.map((t) => /* @__PURE__ */ jsxs10(Row8, { gap: "sm", align: "center", wrap: true, children: [
          /* @__PURE__ */ jsx11(Badge5, { tone: "neutral", children: "Queued" }),
          /* @__PURE__ */ jsx11(WebLink, { href: t.url, children: labelOf(t.id) }),
          /* @__PURE__ */ jsx11(Text11, { size: "xs", muted: true, children: "starts when a lane is free" })
        ] }, t.id))
      ] }, epic.id);
    }),
    runs.filter((r) => r.lanes.length > 0).map((run) => /* @__PURE__ */ jsxs10(Stack7, { gap: "sm", children: [
      /* @__PURE__ */ jsx11(Text11, { muted: true, size: "xs", children: `${shortName(run)} \xB7 ${plural(run.lanes.length, "lane")}` }),
      run.lanes.map((l) => /* @__PURE__ */ jsx11(LaneRow, { lane: { ...l, key: `${run.id}:${l.id}`, title: laneName(run, l), openTitle: run.kind === "issue" ? `#${run.number}` : "Lane", full: l.title, session: l.hasSession ? { kind: "lane", runId: run.id, laneId: l.id } : null }, now }, l.id))
    ] }, run.id))
  ] });
}

// src/panel/run-card.tsx
import { Badge as Badge6, Box as Box6, Button as Button4, atom as atom7, Callout as Callout5, Collapsible as Collapsible4, KeyValue as KeyValue3, Link as Link5, Progress as Progress3, Row as Row9, Skeleton, Stack as Stack8, Text as Text12, Textarea as Textarea3, plugin as plugin7, read as read8, set as set4, update as update8 } from "orca";
import { jsx as jsx12, jsxs as jsxs11 } from "orca/jsx-runtime";
var RUNS_SHOWN = 2;
var settle2 = (p) => p.catch(() => void 0);
var removeErrorAtom = atom7({});
var removeError = (id, reason) => update8(removeErrorAtom, ({ [id]: _, ...rest }) => reason === null ? rest : { ...rest, [id]: reason });
var remove2 = (run) => plugin7.request("run.remove", { runId: run.id }).then(
  () => (removeError(run.id, null), settle2(plugin7.request("epics.get", {}).then((m) => set4(modelAtom, m)))),
  (e) => removeError(run.id, `Couldn't remove it from the panel: ${e instanceof Error ? e.message : String(e)}`)
);
var fold = (run, open3) => update8(openRunsAtom, (m) => ({ ...m, [run.id]: { open: open3, state: run.state, askedAt: run.question?.askedAt ?? null } }));
var refresh = () => settle2(plugin7.request("epics.refresh", {}).then((m) => set4(modelAtom, m)));
var OpenSession2 = ({ run }) => run.hasSession ? /* @__PURE__ */ jsx12(SessionLink, { input: { kind: "run", runId: run.id }, place: "run", label: "Open session" }) : null;
function Reply({ run, now }) {
  const rec = read8(repliesAtom)[run.id];
  const mode = modeOf(run, rec, now);
  const text = currentOf(run, rec)?.text ?? "";
  const sending = mode === "sending";
  return /* @__PURE__ */ jsxs11(Stack8, { gap: "sm", children: [
    mode === "failed" && /* @__PURE__ */ jsx12(Text12, { size: "xs", tone: "danger", children: "Reply not sent. The session didn't respond." }),
    /* @__PURE__ */ jsx12(Textarea3, { label: `Reply to ${shortName(run)}`, labelHidden: true, placeholder: "Reply", rows: 2, value: text, disabled: sending, invalid: mode === "empty", onChange: (v) => draft(run.id, v, run.question?.askedAt ?? "") }),
    mode === "empty" && /* @__PURE__ */ jsx12(Text12, { size: "xs", tone: "danger", children: "Write a reply first" }),
    /* @__PURE__ */ jsxs11(Row9, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx12(Button4, { size: "sm", disabled: sending, onPress: () => void send(run, text, true), children: sending ? "Sending\u2026" : mode === "failed" ? "Try again" : "Send reply" }),
      /* @__PURE__ */ jsx12(OpenSession2, { run })
    ] })
  ] });
}
function StateCallout({ run, now }) {
  const c = calloutOf(run, now);
  if (!c) return null;
  return /* @__PURE__ */ jsx12(Callout5, { tone: c.tone, icon: c.tone === "danger" ? "error" : "warning", title: c.text, children: run.state === "Needs you" && run.question?.replySupported ? /* @__PURE__ */ jsx12(Reply, { run, now }) : /* @__PURE__ */ jsx12(OpenSession2, { run }) });
}
function LinksRow3({ run, now }) {
  const outcome = outcomeOf(run, now);
  if (outcome) {
    return /* @__PURE__ */ jsxs11(Row9, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx12(WebLink, { href: outcome.pr.url, children: `PR #${outcome.pr.number}` }),
      /* @__PURE__ */ jsx12(Text12, { size: "xs", muted: true, children: outcome.text })
    ] });
  }
  const pr = run.lanes.length ? void 0 : run.prs[0];
  if (!run.url && !pr) return null;
  return /* @__PURE__ */ jsxs11(Row9, { gap: "sm", align: "center", wrap: true, children: [
    run.url && /* @__PURE__ */ jsx12(WebLink, { href: run.url, children: "Issue" }),
    pr && /* @__PURE__ */ jsx12(PrParts, { pr })
  ] });
}
function Lanes({ run }) {
  return /* @__PURE__ */ jsxs11(Stack8, { gap: "xs", children: [
    /* @__PURE__ */ jsx12(Text12, { muted: true, size: "xs", children: plural(run.lanes.length, "lane") }),
    run.lanes.map((l) => {
      const pr = l.prs.find((p) => p.state === "Open" || p.state === "Draft");
      return /* @__PURE__ */ jsxs11(Stack8, { gap: "xs", children: [
        /* @__PURE__ */ jsxs11(Row9, { gap: "sm", align: "center", wrap: true, children: [
          /* @__PURE__ */ jsx12(Text12, { size: "xs", children: laneName(run, l) }),
          /* @__PURE__ */ jsx12(Badge6, { tone: stateTone(l.state), children: l.state })
        ] }),
        pr && /* @__PURE__ */ jsx12(Row9, { gap: "sm", align: "center", wrap: true, children: /* @__PURE__ */ jsx12(PrParts, { pr, checksOnly: true }) })
      ] }, l.id);
    })
  ] });
}
function Body2({ run, now, withLanes, stale }) {
  const steps = read8(openStepsAtom)[run.id] ?? false;
  const progress = progressOf(run);
  const next = nowLine(run, now);
  const sent = modeOf(run, read8(repliesAtom)[run.id], now) === "sent";
  const loading2 = isLoading(run);
  const quiet = !loading2 && !run.steps.length;
  const sessionHere = !calloutOf(run, now) && !quiet;
  const details = detailsOf(run, now);
  const agent = read8(modelAtom)?.workspaces.find((w) => w.shownIn === run.id)?.agent;
  return /* @__PURE__ */ jsxs11(Stack8, { gap: "sm", children: [
    /* @__PURE__ */ jsx12(Text12, { weight: "medium", children: run.title }),
    run.state !== "Needs you" && /* @__PURE__ */ jsx12(AgentText, { agent, now }),
    stale && staleLine(run, now) && // shortcut: Text takes no icon, so the stale line is warning text without the warning glyph (§12b).
    /* @__PURE__ */ jsxs11(Row9, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx12(Text12, { size: "xs", tone: "warning", children: staleLine(run, now) }),
      /* @__PURE__ */ jsx12(Link5, { onPress: () => void refresh(), children: "Try again" })
    ] }),
    sent && /* @__PURE__ */ jsx12(Text12, { size: "xs", tone: "success", children: "Reply sent." }),
    /* @__PURE__ */ jsx12(StateCallout, { run, now }),
    /* @__PURE__ */ jsx12(LinksRow3, { run, now }),
    loading2 && /* @__PURE__ */ jsxs11(Stack8, { gap: "xs", children: [
      /* @__PURE__ */ jsx12(Skeleton, { shape: "text", lines: 2, label: "Loading steps" }),
      /* @__PURE__ */ jsx12(Text12, { muted: true, size: "xs", children: "Loading steps" })
    ] }),
    quiet && /* @__PURE__ */ jsxs11(Row9, { gap: "sm", align: "center", wrap: true, children: [
      !agent && /* @__PURE__ */ jsx12(Text12, { size: "xs", children: "This session reports no steps." }),
      /* @__PURE__ */ jsx12(OpenSession2, { run })
    ] }),
    progress && (progress.bar ? /* @__PURE__ */ jsx12(Progress3, { label: progress.label, value: progress.value }) : /* @__PURE__ */ jsx12(Text12, { size: "xs", children: progress.label })),
    next && !steps && /* @__PURE__ */ jsx12(Text12, { size: "xs", children: next }),
    withLanes && run.lanes.length > 0 && /* @__PURE__ */ jsx12(Lanes, { run }),
    (run.steps.length > 0 || sessionHere && run.hasSession) && /* @__PURE__ */ jsxs11(Row9, { gap: "md", align: "center", wrap: true, children: [
      run.steps.length > 0 && /* @__PURE__ */ jsx12(Link5, { onPress: () => update8(openStepsAtom, (m) => ({ ...m, [run.id]: !steps })), children: steps ? "Hide steps" : `Show ${run.steps.length} steps` }),
      sessionHere && /* @__PURE__ */ jsx12(OpenSession2, { run })
    ] }),
    steps && /* @__PURE__ */ jsx12(Steps, { steps: run.steps, now }),
    steps && details.length > 0 && /* @__PURE__ */ jsx12(KeyValue3, { label: "Details", items: details }),
    removable(run) && /* @__PURE__ */ jsxs11(Stack8, { gap: "xs", children: [
      /* @__PURE__ */ jsx12(Row9, { children: /* @__PURE__ */ jsx12(Button4, { size: "xs", variant: "outline", onPress: () => void remove2(run), children: "Remove from panel" }) }),
      read8(removeErrorAtom)[run.id] && /* @__PURE__ */ jsx12(Text12, { size: "xs", tone: "danger", children: read8(removeErrorAtom)[run.id] })
    ] })
  ] });
}
function RunCard({ run, open: open3, now, withLanes, stale }) {
  const badge = badgeOf(run);
  const line = open3 ? stale ? null : ageLine(run, now) : stale && staleLine(run, now) || (foldedLine(run, now) ?? ageLine(run, now));
  return /* @__PURE__ */ jsx12(Box6, { border: true, radius: "md", padding: "sm", children: /* @__PURE__ */ jsxs11(Row9, { gap: "sm", align: "start", wrap: true, children: [
    /* @__PURE__ */ jsx12(Box6, { grow: true, width: "0%", minWidth: 180, children: /* @__PURE__ */ jsx12(Collapsible4, { title: open3 ? openTitle2(run) : title(run), description: line ?? void 0, open: open3, onChange: (o) => fold(run, o), children: /* @__PURE__ */ jsx12(Body2, { run, now, withLanes, stale }) }) }),
    /* @__PURE__ */ jsx12(Box6, { paddingY: "sm", children: /* @__PURE__ */ jsx12(Badge6, { tone: badge.tone, children: badge.text }) })
  ] }) });
}
function runView(runs, epics) {
  const sorted = sortRuns(runs);
  const toggles = read8(openRunsAtom);
  const byRule = openRunId(sorted, epics);
  const all = read8(moreRunsAtom) || sorted.length <= RUNS_SHOWN;
  const shown = all ? sorted : sorted.slice(0, RUNS_SHOWN);
  const isOpen = (r) => shown.includes(r) && foldOf(toggles[r.id], r, r.id === byRule);
  return { sorted, shown, hidden: all ? [] : sorted.slice(RUNS_SHOWN), isOpen };
}
function goToRun(run) {
  set4(moreRunsAtom, true);
  fold(run, true);
}
function RunList({ runs, epics, now, allFail }) {
  const { shown, hidden, isOpen } = runView(runs, epics);
  return /* @__PURE__ */ jsxs11(Stack8, { gap: "sm", children: [
    shown.map((r) => /* @__PURE__ */ jsx12(RunCard, { run: r, open: isOpen(r), now, withLanes: epics.length === 0, stale: !allFail && !!r.readError }, r.id)),
    hidden.length > 0 && /* @__PURE__ */ jsx12(Row9, { children: /* @__PURE__ */ jsx12(Link5, { onPress: () => set4(moreRunsAtom, true), children: moreLine(hidden) }) })
  ] });
}

// src/panel/shell.tsx
import { Fragment as Fragment4, jsx as jsx13, jsxs as jsxs12 } from "orca/jsx-runtime";
var isFirstLoad = (e) => e.lastReadAt === null && e.tickets.length === 0;
var mergedLine = (e) => `${e.counts.merged} of ${e.counts.total} merged`;
var lanesLine = (e) => `${e.counts.activeLanes} of ${e.counts.cap} lanes active`;
var percent = (e) => e.counts.total ? Math.round(100 * e.counts.merged / e.counts.total) : 0;
var loading = (e) => /* @__PURE__ */ jsx13(Spinner3, { label: `Loading ${labelOf(e.id)} from ${trackerName(e)}\u2026` });
function goTo(epic, ticket) {
  set5(tabAtom, "tickets");
  update9(openEpicsAtom, (m) => ({ ...m, [epic.id]: true }));
  update9(openTicketsAtom, (m) => ({ ...m, [ticket.id]: true }));
}
function GoTo({ epic, ticket, button, label }) {
  return button ? /* @__PURE__ */ jsx13(Button5, { size: "xs", variant: "outline", onPress: () => goTo(epic, ticket), children: label }) : /* @__PURE__ */ jsx13(Row10, { children: /* @__PURE__ */ jsx13(Link6, { onPress: () => goTo(epic, ticket), children: label }) });
}
function Alerts({ epics, now }) {
  const many = epics.length > 1;
  const { asks, failed: failed2 } = callouts(epics);
  const where = (e) => many ? ` \xB7 in ${labelOf(e.id)}` : "";
  return /* @__PURE__ */ jsxs12(Stack9, { gap: "sm", children: [
    asks.map(({ epic, ticket }) => /* @__PURE__ */ jsx13(Callout6, { tone: "warning", icon: "warning", title: many ? `${labelOf(ticket.id)} ${ticket.title}${where(epic)}` : `${labelOf(ticket.id)} needs you`, children: /* @__PURE__ */ jsxs12(Stack9, { gap: "xs", children: [
      many && /* @__PURE__ */ jsx13(Text13, { muted: true, size: "xs", children: askedLine(ticket, now) ?? "" }),
      many && /* @__PURE__ */ jsx13(Text13, { size: "xs", children: clamp(ticket.question?.text ?? "") }),
      /* @__PURE__ */ jsx13(GoTo, { epic, ticket, button: many, label: "Reply" })
    ] }) }, ticket.id)),
    failed2.map(({ epic, ticket }) => /* @__PURE__ */ jsx13(Callout6, { tone: "danger", icon: "error", title: `${labelOf(ticket.id)} failed${where(epic)}`, children: /* @__PURE__ */ jsx13(GoTo, { epic, ticket, button: false, label: "See why" }) }, ticket.id))
  ] });
}
function Tickets({ epic, now }) {
  const openTickets = read9(openTicketsAtom);
  const { active, waiting, closed } = groupTickets(epic.tickets);
  const rows = (tickets) => tickets.map((t) => /* @__PURE__ */ jsx13(TicketRow, { ticket: t, epic, now, open: openTickets[t.id] ?? false, onOpenChange: (o) => update9(openTicketsAtom, (m) => ({ ...m, [t.id]: o })) }, t.id));
  const openClosed = read9(openClosedAtom)[epic.id] ?? active.length + waiting.length === 0;
  return /* @__PURE__ */ jsxs12(Stack9, { gap: "sm", children: [
    active.length > 0 && /* @__PURE__ */ jsx13(Text13, { muted: true, size: "xs", children: `In progress \xB7 ${active.length}` }),
    rows(active),
    waiting.length > 0 && /* @__PURE__ */ jsx13(Text13, { muted: true, size: "xs", children: waitingLine(waiting) }),
    rows(waiting),
    closed.length > 0 && /* @__PURE__ */ jsx13(Collapsible5, { title: closedLine(closed), open: openClosed, onChange: (o) => update9(openClosedAtom, (m) => ({ ...m, [epic.id]: o })), children: /* @__PURE__ */ jsx13(Stack9, { gap: "sm", children: rows(closed) }) })
  ] });
}
function Orchestrator({ epic, now }) {
  const own = read9(modelAtom)?.workspaces.find((w) => w.shownIn === epic.id);
  const agent = own?.agent;
  if (!own || agent?.state !== "Needs you") return /* @__PURE__ */ jsx13(AgentText, { agent, now, who: epic.hasOrchestrator ? "Orchestrator" : "The epic's session" });
  return /* @__PURE__ */ jsx13(Callout6, { tone: "warning", icon: "warning", title: epic.hasOrchestrator ? "The orchestrator needs you" : "The epic's session needs you", children: /* @__PURE__ */ jsxs12(Stack9, { gap: "xs", children: [
    agent.message && /* @__PURE__ */ jsx13(Text13, { size: "xs", children: agent.message }),
    /* @__PURE__ */ jsx13(SessionLink, { input: { kind: "workspace", workspaceId: own.id }, place: "orchestrator", label: "Open session" })
  ] }) });
}
function Group({ epic, index, now }) {
  const open3 = read9(openEpicsAtom)[epic.id] ?? index === 0;
  return /* @__PURE__ */ jsx13(Collapsible5, { title: open3 ? openTitle(epic) : foldedTitle(epic), description: epic.end === "running" ? `${mergedLine(epic)} \xB7 ${lanesLine(epic)}` : mergedLine(epic), open: open3, onChange: (o) => update9(openEpicsAtom, (m) => ({ ...m, [epic.id]: o })), children: isFirstLoad(epic) ? loading(epic) : /* @__PURE__ */ jsxs12(Stack9, { gap: "sm", children: [
    epic.title !== epic.id && /* @__PURE__ */ jsx13(Text13, { weight: "medium", children: epic.title }),
    /* @__PURE__ */ jsx13(EpicEnd, { epic }),
    /* @__PURE__ */ jsx13(Progress4, { label: mergedLine(epic), value: percent(epic) }),
    /* @__PURE__ */ jsx13(Orchestrator, { epic, now }),
    /* @__PURE__ */ jsx13(Tickets, { epic, now })
  ] }) });
}
function TicketsTab({ epics, now }) {
  if (epics.length === 1) return /* @__PURE__ */ jsx13(Tickets, { epic: epics[0], now });
  return /* @__PURE__ */ jsx13(Stack9, { gap: "sm", children: epics.map((e, i) => /* @__PURE__ */ jsx13(Group, { epic: e, index: i, now }, e.id)) });
}
function useStart(epics) {
  return { runningEpicIds: epics.map((e) => e.id), open: read9(startOpenAtom), onOpenChange: (o) => set5(startOpenAtom, o) };
}
var StartButton = ({ start }) => start.open || read9(formAtom).open ? null : /* @__PURE__ */ jsx13(StartEpic, { ...start, placement: "button" });
function Badges({ epics, runs = [] }) {
  const { isOpen } = runView(runs, epics);
  const folded = foldedAsks(epics, read9(openTicketsAtom), read9(openEpicsAtom), read9(tabAtom) === "tickets") + runs.filter((r) => r.state === "Needs you" && !isOpen(r)).length;
  const tickets = read9(tabAtom) === "tickets";
  const openEpics = read9(openEpicsAtom);
  const waiting = (read9(modelAtom)?.workspaces ?? []).filter(
    (w) => w.agent?.state === "Needs you" && (runs.some((r) => r.id === w.shownIn && r.state !== "Needs you" && !isOpen(r)) || epics.length > 1 && epics.some((e, i) => e.id === w.shownIn && !(tickets && (openEpics[e.id] ?? i === 0))))
  ).length;
  const asks = folded + waiting;
  const working = workingCount(read9(modelAtom)?.workspaces ?? []);
  const failed2 = totals(epics).failed + runs.filter((r) => r.state === "Failed").length;
  return /* @__PURE__ */ jsxs12(Fragment4, { children: [
    asks > 0 && /* @__PURE__ */ jsx13(Badge7, { tone: "warning", children: `${asks} needs you` }),
    failed2 > 0 && /* @__PURE__ */ jsx13(Badge7, { tone: "danger", children: `${failed2} failed` }),
    working > 0 && /* @__PURE__ */ jsx13(Badge7, { tone: "accent", children: `${working} working` })
  ] });
}
function Header({ epics }) {
  const start = useStart(epics);
  const [one] = epics;
  if (epics.length > 1) {
    return /* @__PURE__ */ jsxs12(Stack9, { gap: "sm", children: [
      /* @__PURE__ */ jsxs12(Row10, { gap: "sm", align: "center", wrap: true, children: [
        /* @__PURE__ */ jsx13(Heading, { level: 3, children: `${epics.length} epics` }),
        /* @__PURE__ */ jsx13(Badges, { epics })
      ] }),
      /* @__PURE__ */ jsx13(StartButton, { start })
    ] });
  }
  return /* @__PURE__ */ jsxs12(Stack9, { gap: "sm", children: [
    /* @__PURE__ */ jsx13(Heading, { level: 3, children: epicTitle(one) }),
    /* @__PURE__ */ jsx13(Row10, { children: /* @__PURE__ */ jsx13(WebLink, { href: one.url, children: `${labelOf(one.id)} on ${trackerName(one)}` }) }),
    !isFirstLoad(one) && /* @__PURE__ */ jsx13(Progress4, { label: mergedLine(one), value: percent(one) }),
    !isFirstLoad(one) && /* @__PURE__ */ jsxs12(Row10, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx13(Badges, { epics }),
      /* @__PURE__ */ jsx13(Text13, { muted: true, size: "xs", children: lanesLine(one) }),
      /* @__PURE__ */ jsx13(StartButton, { start })
    ] }),
    !isFirstLoad(one) && /* @__PURE__ */ jsx13(Orchestrator, { epic: one, now: Date.now() })
  ] });
}
function Plain({ start, model, now }) {
  const formOpen = start.open || read9(formAtom).open;
  return /* @__PURE__ */ jsxs12(Stack9, { gap: "md", children: [
    /* @__PURE__ */ jsxs12(Row10, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx13(Heading, { level: 3, children: "Activity" }),
      /* @__PURE__ */ jsx13(Badges, { epics: [] }),
      /* @__PURE__ */ jsx13(StartButton, { start })
    ] }),
    /* @__PURE__ */ jsx13(StartEpic, { ...start, placement: "form" }),
    /* @__PURE__ */ jsx13(WorkReadError, { model, now }),
    /* @__PURE__ */ jsx13(WorkList, { workspaces: model.workspaces, now }),
    !formOpen && !model.workspaces.length && !model.workspacesError && /* @__PURE__ */ jsx13(Text13, { muted: true, children: "No activity yet. Press Start to run an epic, an issue or a task." })
  ] });
}
function RunAlerts({ runs, epics }) {
  const { isOpen } = runView(runs, epics);
  const folded = runs.filter((r) => !isOpen(r));
  return /* @__PURE__ */ jsxs12(Fragment4, { children: [
    folded.filter((r) => r.state === "Needs you").map((r) => /* @__PURE__ */ jsx13(Callout6, { tone: "warning", icon: "warning", title: `${shortName(r)} needs you`, children: /* @__PURE__ */ jsx13(Row10, { children: /* @__PURE__ */ jsx13(Link6, { onPress: () => goToRun(r), children: "Reply" }) }) }, r.id)),
    folded.filter((r) => r.state === "Failed").map((r) => /* @__PURE__ */ jsx13(Callout6, { tone: "danger", icon: "error", title: `${shortName(r)} failed`, children: /* @__PURE__ */ jsx13(Row10, { children: /* @__PURE__ */ jsx13(Link6, { onPress: () => goToRun(r), children: "See why" }) }) }, r.id))
  ] });
}
function RunsReadError({ runs, now }) {
  if (!runs.every((r) => r.readError)) return null;
  const reads = runs.map((r) => r.lastReadAt).filter((t) => t !== null).sort();
  const source = sourceName(runs[0].readError?.source);
  return /* @__PURE__ */ jsx13(Callout6, { tone: "warning", icon: "warning", title: `Couldn't reach ${source}.${reads.length ? ` Showing data from ${ago(reads[0], now)} ago.` : ""}`, children: /* @__PURE__ */ jsx13(Button5, { size: "xs", variant: "outline", onPress: () => void plugin8.request("epics.refresh", {}).then((m) => set5(modelAtom, m), () => void 0), children: "Try again" }) });
}
function EpicTabs({ epics, model, now }) {
  const tab = read9(tabAtom);
  const [one] = epics;
  return /* @__PURE__ */ jsxs12(Stack9, { gap: "md", children: [
    epics.length === 1 && /* @__PURE__ */ jsxs12(Stack9, { gap: "sm", children: [
      /* @__PURE__ */ jsx13(Heading, { level: 3, children: epicTitle(one) }),
      /* @__PURE__ */ jsx13(Row10, { children: /* @__PURE__ */ jsx13(WebLink, { href: one.url, children: `${labelOf(one.id)} on ${trackerName(one)}` }) }),
      isFirstLoad(one) ? loading(one) : /* @__PURE__ */ jsx13(Progress4, { label: mergedLine(one), value: percent(one) }),
      !isFirstLoad(one) && /* @__PURE__ */ jsx13(Text13, { muted: true, size: "xs", children: lanesLine(one) }),
      !isFirstLoad(one) && /* @__PURE__ */ jsx13(Orchestrator, { epic: one, now }),
      /* @__PURE__ */ jsx13(ReadError, { epics, now }),
      /* @__PURE__ */ jsx13(EpicEnd, { epic: one })
    ] }),
    epics.length > 1 && /* @__PURE__ */ jsx13(ReadError, { epics, now }),
    /* @__PURE__ */ jsxs12(Tabs2, { label: "Panel", value: tab, onChange: (v) => set5(tabAtom, v), children: [
      /* @__PURE__ */ jsx13(Tab2, { value: "tickets", label: "Tickets" }),
      /* @__PURE__ */ jsx13(Tab2, { value: "lanes", label: "Lanes" }),
      /* @__PURE__ */ jsx13(Tab2, { value: "activity", label: "Activity" })
    ] }),
    tab === "tickets" && /* @__PURE__ */ jsx13(TicketsTab, { epics, now }),
    tab === "lanes" && /* @__PURE__ */ jsx13(LanesTab, { epics, runs: model.runs, lanes: model.lanes, now }),
    tab === "activity" && /* @__PURE__ */ jsx13(ActivityTab, { model })
  ] });
}
function WithRuns({ model, epics, now }) {
  const start = useStart(epics);
  return /* @__PURE__ */ jsxs12(Stack9, { gap: "md", children: [
    /* @__PURE__ */ jsxs12(Row10, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx13(Heading, { level: 3, children: "Activity" }),
      /* @__PURE__ */ jsx13(Badges, { epics, runs: model.runs }),
      /* @__PURE__ */ jsx13(StartButton, { start })
    ] }),
    /* @__PURE__ */ jsx13(RunsReadError, { runs: model.runs, now }),
    /* @__PURE__ */ jsx13(StartEpic, { ...start, placement: "form" }),
    /* @__PURE__ */ jsxs12(Stack9, { gap: "sm", children: [
      /* @__PURE__ */ jsx13(Alerts, { epics, now }),
      /* @__PURE__ */ jsx13(RunAlerts, { runs: model.runs, epics })
    ] }),
    /* @__PURE__ */ jsx13(RunList, { runs: model.runs, epics, now, allFail: model.runs.every((r) => r.readError) }),
    /* @__PURE__ */ jsx13(WorkReadError, { model, now }),
    /* @__PURE__ */ jsx13(WorkList, { workspaces: model.workspaces, now }),
    epics.length > 0 && /* @__PURE__ */ jsx13(EpicTabs, { epics, model, now })
  ] });
}
function Shell() {
  const model = read9(modelAtom);
  const tab = read9(tabAtom);
  const start = useStart(model?.epics ?? []);
  const now = Date.now();
  if (!model) return /* @__PURE__ */ jsx13(Spinner3, { label: "Loading", labelHidden: true });
  if (model.epics.length === 0 && model.runs.length === 0) return /* @__PURE__ */ jsx13(Plain, { start, model, now });
  const epics = finishedLast([...model.epics].sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? "")));
  if (model.runs.length > 0) return /* @__PURE__ */ jsx13(WithRuns, { model, epics, now });
  if (epics.length === 1 && isFirstLoad(epics[0])) {
    return /* @__PURE__ */ jsxs12(Stack9, { gap: "md", children: [
      /* @__PURE__ */ jsx13(Header, { epics }),
      loading(epics[0])
    ] });
  }
  return /* @__PURE__ */ jsxs12(Stack9, { gap: "md", children: [
    /* @__PURE__ */ jsx13(Header, { epics }),
    /* @__PURE__ */ jsx13(ReadError, { epics, now }),
    epics.length === 1 && /* @__PURE__ */ jsx13(EpicEnd, { epic: epics[0] }),
    /* @__PURE__ */ jsx13(StartEpic, { ...start, placement: "form" }),
    /* @__PURE__ */ jsx13(WorkReadError, { model, now }),
    /* @__PURE__ */ jsx13(WorkList, { workspaces: model.workspaces, now }),
    /* @__PURE__ */ jsxs12(Tabs2, { label: "Panel", value: tab, onChange: (v) => set5(tabAtom, v), children: [
      /* @__PURE__ */ jsx13(Tab2, { value: "tickets", label: "Tickets" }),
      /* @__PURE__ */ jsx13(Tab2, { value: "lanes", label: "Lanes" }),
      /* @__PURE__ */ jsx13(Tab2, { value: "activity", label: "Activity" })
    ] }),
    tab === "tickets" && /* @__PURE__ */ jsxs12(Stack9, { gap: "md", children: [
      /* @__PURE__ */ jsx13(Alerts, { epics, now }),
      /* @__PURE__ */ jsx13(TicketsTab, { epics, now })
    ] }),
    tab === "lanes" && /* @__PURE__ */ jsx13(LanesTab, { epics, lanes: model.lanes, now }),
    tab === "activity" && /* @__PURE__ */ jsx13(ActivityTab, { model })
  ] });
}

// src/panel.tsx
import { jsx as jsx14 } from "orca/jsx-runtime";
var withRuns = (m) => m.runs && m.workspaces ? m : { ...m, runs: m.runs ?? [], workspaces: m.workspaces ?? [] };
function setup(ctx) {
  setupStartEpic(ctx);
  const show = (model) => {
    set6(modelAtom, withRuns(model));
    pruneReplies(withRuns(model));
  };
  ctx.subscriptions.push(plugin9.on("epics.changed", show));
  plugin9.request("epics.get", {}).then(
    (model) => {
      if (!ctx.signal.aborted) show(model);
    },
    // shortcut: a failed first read shows no epics; the read-error states are #17's.
    () => ctx.signal.aborted || set6(modelAtom, { epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] })
  );
}
function Panel() {
  return /* @__PURE__ */ jsx14(Shell, {});
}
export {
  Panel as default,
  setup
};
