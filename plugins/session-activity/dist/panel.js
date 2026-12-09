// src/panel.tsx
import { plugin as plugin7, set as set6 } from "orca";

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
  const open2 = (t) => t.id === ticketId && t.state === "Needs you" && t.question?.askedAt === askedAt;
  return {
    ...model,
    runs: model.runs.map((r) => open2(r) ? { ...r, state: "Running", question: null } : r),
    epics: model.epics.map((epic) => {
      if (!epic.tickets.some(open2)) return epic;
      const tickets = epic.tickets.map((t) => open2(t) ? { ...t, state: "Running", question: null } : t);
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
import { Badge as Badge5, Button as Button5, Callout as Callout5, Collapsible as Collapsible4, Heading, Link as Link10, Progress as Progress2, Row as Row9, Spinner as Spinner3, Stack as Stack8, Tab as Tab2, Tabs as Tabs2, Text as Text10, plugin as plugin6, read as read7, set as set5, update as update7 } from "orca";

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
import { Button as Button2, Callout as Callout2, Link as Link3, Row as Row3, Stack as Stack3, Text as Text3, plugin as plugin3, set } from "orca";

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
  const key = `${place}:${input.ticketId ?? input.runId}:${input.laneId ?? ""}`;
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
var stateTone = (s) => ({ "Needs you": "warning", Failed: "danger", Stuck: "warning", Merged: "success", Canceled: "neutral", "Merge-ready": "success", Running: "accent", "In review": "accent", "PR open": "accent", Queued: "neutral", Blocked: "neutral" })[s];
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

// src/panel/epic-end.tsx
import { jsx as jsx3, jsxs as jsxs3 } from "orca/jsx-runtime";
var settle = (p) => p.catch(() => void 0);
var remove = (epic) => settle(plugin3.request("epic.remove", { epicId: epic.id }).then(() => plugin3.request("epics.get", {})).then((m) => set(modelAtom, m)));
var tryAgain = () => settle(plugin3.request("epics.refresh", {}).then((m) => set(modelAtom, m)));
var prs = (n) => `${n} PR${n === 1 ? "" : "s"}`;
function Remove({ epic }) {
  return /* @__PURE__ */ jsxs3(Row3, { gap: "sm", align: "center", wrap: true, children: [
    /* @__PURE__ */ jsx3(Button2, { size: "xs", variant: "outline", onPress: () => void remove(epic), children: "Remove from panel" }),
    /* @__PURE__ */ jsx3(Text3, { muted: true, size: "xs", children: `This doesn't change the epic in ${trackerName(epic)}.` })
  ] });
}
function EpicEnd({ epic }) {
  const n = labelOf(epic.id);
  const { merged: merged2, total } = epic.counts;
  switch (epic.end) {
    case "done":
      return /* @__PURE__ */ jsx3(Callout2, { tone: "success", icon: "check", title: `${n} is done. All ${total} tickets are merged.`, children: /* @__PURE__ */ jsx3(Remove, { epic }) });
    case "merge-ready":
      return /* @__PURE__ */ jsx3(Callout2, { tone: "neutral", icon: "info", title: `${n} is ready to merge. Merge the ${prs(epic.mergeReadyPrs.length)} and the orchestrator closes the epic.`, children: /* @__PURE__ */ jsxs3(Stack3, { gap: "xs", children: [
        /* @__PURE__ */ jsx3(Row3, { gap: "md", wrap: true, children: epic.mergeReadyPrs.map((pr) => /* @__PURE__ */ jsx3(Link3, { href: pr.url, children: `PR #${pr.number} \xB7 ${labelOf(pr.ticketId)}` }, pr.number)) }),
        /* @__PURE__ */ jsx3(Remove, { epic })
      ] }) });
    case "failed": {
      const ticket = epic.tickets.find((t) => t.id === epic.failed?.ticketId);
      const pr = ticket?.prs[0];
      return /* @__PURE__ */ jsx3(Callout2, { tone: "warning", icon: "warning", title: `${n} ended: ${merged2} of ${total} merged${ticket ? `, ${labelOf(ticket.id)} failed` : ""}.`, children: /* @__PURE__ */ jsxs3(Stack3, { gap: "xs", children: [
        (ticket?.hasSession || pr) && /* @__PURE__ */ jsxs3(Row3, { gap: "md", wrap: true, children: [
          ticket?.hasSession && /* @__PURE__ */ jsx3(LaneLink, { ticketId: ticket.id, place: "end" }),
          pr && /* @__PURE__ */ jsx3(Link3, { href: pr.url, children: `PR #${pr.number}` })
        ] }),
        /* @__PURE__ */ jsx3(Remove, { epic })
      ] }) });
    }
    case "stopped":
      return /* @__PURE__ */ jsx3(Callout2, { tone: "warning", icon: "warning", title: `${n} stopped: ${merged2} of ${total} merged. The orchestrator is no longer running.`, children: /* @__PURE__ */ jsx3(Remove, { epic }) });
    default:
      return null;
  }
}
function ReadError({ epics, now }) {
  const failing = epics.filter((e) => e.readError);
  if (!failing.length) return null;
  const source = sourceName(failing[0].readError?.source);
  const reads = failing.map((e) => e.lastReadAt).filter((t) => t !== null).sort();
  const age = reads.length ? ` Showing data from ${ago(reads[0], now)} ago.` : "";
  return /* @__PURE__ */ jsx3(Callout2, { tone: "warning", icon: "warning", title: `Couldn't reach ${source}.${age}`, children: /* @__PURE__ */ jsx3(Button2, { size: "xs", variant: "outline", onPress: () => void tryAgain(), children: "Try again" }) });
}

// src/panel/start-epic.tsx
import { Box as Box2, Button as Button3, Callout as Callout3, Field, Link as Link4, Row as Row4, Select, Spinner as Spinner2, Stack as Stack4, Tab, Tabs, Text as Text4, Textarea as Textarea2, read as read3, set as set3 } from "orca";

// src/panel/start-epic/state.ts
import { atom as atom4, plugin as plugin4, set as set2, update as update3 } from "orca";
var blank = { open: false, tab: "epic", epicId: "", issueId: "", text: "", notes: "", phase: "idle", error: "" };
var formAtom = atom4("start-form", blank, { persist: "plugin" });
var tabOf = (f) => f.tab ?? "epic";
var listAtom = atom4(null);
var issuesAtom = atom4(null);
var skillAtom = atom4(void 0);
var STARTING_MS = 12e4;
var failed = (e) => ({ error: "failed", reason: e instanceof Error ? e.message : String(e) });
var settled = (running, id) => update3(formAtom, (f) => f.phase === "starting" && running.includes(id(f) ?? "") ? blank : f);
function loadEpics() {
  set2(listAtom, null);
  plugin4.request("epics.open", {}).then(
    (out) => {
      set2(listAtom, out);
      if ("running" in out) settled(out.running, (f) => tabOf(f) === "epic" ? f.epicId : void 0);
    },
    (e) => set2(listAtom, failed(e))
  );
}
function loadIssues() {
  set2(issuesAtom, null);
  plugin4.request("issues.open", {}).then(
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
  update3(formAtom, (f) => f.phase === "starting" && f.since !== void 0 && Date.now() - f.since > STARTING_MS ? { ...f, phase: "idle" } : f);
  ctx.subscriptions.push(
    plugin4.on(
      "epics.changed",
      (model) => update3(formAtom, (f) => {
        if (f.phase !== "starting" && f.phase !== "error") return f;
        const tab = tabOf(f);
        const epicRuns = tab === "epic" && model.epics.some((e) => e.id === f.epicId && e.hasOrchestrator && e.end === "running");
        const issueRuns = tab === "issue" && (model.runs ?? []).some((r) => r.id === f.issueId && r.hasSession);
        return epicRuns || issueRuns ? blank : f;
      })
    )
  );
  loadList();
  plugin4.request("settings.skill", {}).then(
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
      return picked ? () => plugin4.request("epic.start", { epicId: picked, ...notes }, { timeoutMs: STARTING_MS }) : null;
    case "issue":
      return picked ? () => plugin4.request("run.start", { kind: "issue", issueId: picked, ...notes }, { timeoutMs: STARTING_MS }) : null;
    case "task": {
      const text = (f.text ?? "").trim();
      return text ? () => plugin4.request("run.start", { kind: "task", text, ...notes }, { timeoutMs: STARTING_MS }) : null;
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
  update3(formAtom, (cur) => {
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
import { jsx as jsx4, jsxs as jsxs4 } from "orca/jsx-runtime";
var hashes = (ids) => {
  const n = ids.map(labelOf);
  return n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
};
var NO_PICK = { epic: "Pick an epic.", issue: "Pick an issue.", task: "Describe the task." };
function StartEpic({ placement, open: open2, onOpenChange }) {
  const f = read3(formAtom);
  const isOpen = open2 || f.open;
  if (placement === "button") {
    return /* @__PURE__ */ jsx4(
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
  return /* @__PURE__ */ jsx4(Box2, { border: true, radius: "md", padding: "sm", children: /* @__PURE__ */ jsx4(Body, { f, onOpenChange }) });
}
function listView(kind) {
  const list = kind === "epic" ? read3(listAtom) : read3(issuesAtom);
  if (list === null) return { node: "loading" };
  if ("error" in list) return { node: list.error === "not_found" ? "missing" : "failed", reason: list.reason };
  const items = "epics" in list ? list.epics : list.issues;
  const offered = items.filter((e) => !list.running.includes(e.id));
  if (!offered.length) return { node: "none", repo: list.repo };
  const cap2 = read3(modelAtom)?.lanes.cap ?? 3;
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
  const skill = read3(skillAtom);
  const cancel = () => {
    resetStart();
    set3(formAtom, blank);
    onOpenChange(false);
  };
  const cancelButton = /* @__PURE__ */ jsx4(Button3, { variant: "outline", onPress: cancel, children: "Cancel" });
  const edit = (patch) => set3(formAtom, { ...f, ...patch, phase: "idle" });
  const tabs = (
    // A tab switch resets the phase, so it must not happen while a start is in flight.
    /* @__PURE__ */ jsxs4(Tabs, { label: "Start", value: tab, onChange: (v) => f.phase === "starting" || edit({ tab: v }), children: [
      /* @__PURE__ */ jsx4(Tab, { value: "epic", label: "Epic", disabled: f.phase === "starting" }),
      /* @__PURE__ */ jsx4(Tab, { value: "issue", label: "Issue", disabled: f.phase === "starting" }),
      /* @__PURE__ */ jsx4(Tab, { value: "task", label: "Task", disabled: f.phase === "starting" })
    ] })
  );
  const list = tab === "task" ? null : listView(tab);
  if (list && "node" in list) {
    const [plural2, one] = WHAT[tab];
    const retry = tab === "epic" ? loadEpics : loadIssues;
    return /* @__PURE__ */ jsxs4(Stack4, { gap: "md", children: [
      tabs,
      list.node === "loading" && /* @__PURE__ */ jsx4(Spinner2, { label: tab === "epic" ? "Loading open epics from GitHub\u2026" : "Reading open issues from GitHub\u2026" }),
      list.node === "missing" && /* @__PURE__ */ jsx4(Text4, { children: `Install the GitHub CLI (gh) on this computer to run ${one}.` }),
      list.node === "failed" && /* @__PURE__ */ jsx4(Callout3, { tone: "danger", icon: "error", title: `Couldn't load open ${plural2} from GitHub.`, children: /* @__PURE__ */ jsxs4(Stack4, { gap: "sm", children: [
        list.reason && /* @__PURE__ */ jsx4(Text4, { size: "xs", children: list.reason }),
        /* @__PURE__ */ jsx4(Row4, { children: /* @__PURE__ */ jsx4(Button3, { onPress: retry, children: "Try again" }) })
      ] }) }),
      list.node === "none" && /* @__PURE__ */ jsx4(Text4, { children: list.repo ? `There are no open ${plural2} in ${list.repo}.` : `There are no open ${plural2} here.` }),
      /* @__PURE__ */ jsxs4(Row4, { gap: "md", align: "center", children: [
        cancelButton,
        list.node === "none" && list.repo && /* @__PURE__ */ jsx4(Link4, { href: `https://github.com/${list.repo}`, children: "Open GitHub" })
      ] })
    ] });
  }
  const chosen = tab === "epic" ? f.epicId : f.issueId ?? "";
  const picked = list ? list.options.some((o) => o.value === chosen) ? chosen : list.options.length === 1 ? list.options[0].value : "" : "";
  const starting = f.phase === "starting";
  const fieldError = f.phase === "nopick" ? NO_PICK[tab] : f.phase === "invalid" ? f.error : void 0;
  const shownId = picked || chosen;
  const what = tab === "task" ? "the task" : `${tab === "epic" ? "epic " : ""}#${numberOf(shownId)}`;
  return /* @__PURE__ */ jsxs4(Stack4, { gap: "md", children: [
    tabs,
    list ? /* @__PURE__ */ jsx4(Field, { label: tab === "epic" ? "Epic" : "Issue", description: fieldError ? void 0 : list.helper(picked), error: fieldError, children: /* @__PURE__ */ jsx4(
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
    ) }) : /* @__PURE__ */ jsx4(Field, { label: "Task", description: fieldError ? void 0 : "One session works the task.", error: fieldError, children: /* @__PURE__ */ jsx4(Textarea2, { label: "Task", labelHidden: true, placeholder: "What should the session do?", rows: 2, value: f.text ?? "", invalid: !!fieldError, disabled: starting, onChange: (text) => edit({ text }) }) }),
    /* @__PURE__ */ jsx4(Textarea2, { label: "Notes (optional)", placeholder: tab === "epic" ? "Anything the orchestrator should know" : "Anything the session should know", rows: 3, value: f.notes, disabled: starting, onChange: (notes) => edit({ notes }) }),
    tab === "epic" && skill === null && /* @__PURE__ */ jsx4(Text4, { muted: true, size: "xs", children: "Skill: none (set one in the plugin settings)" }),
    starting && /* @__PURE__ */ jsxs4(Stack4, { gap: "xs", children: [
      /* @__PURE__ */ jsx4(Spinner2, { label: tab === "task" ? "Starting the task\u2026" : `Starting ${what}\u2026` }),
      /* @__PURE__ */ jsx4(Text4, { muted: true, size: "xs", children: tab === "epic" ? "Opening the orchestrator session" : "Opening the session" }),
      /* @__PURE__ */ jsx4(Button3, { variant: "outline", onPress: cancel, children: "Cancel" })
    ] }),
    f.phase === "error" && // Start below stays the retry (§11b), so the Callout holds only the reason.
    /* @__PURE__ */ jsx4(Callout3, { tone: "danger", icon: "error", title: `Couldn't start ${tab === "task" ? "the task" : `#${numberOf(shownId)}`}.`, children: /* @__PURE__ */ jsx4(Text4, { size: "xs", children: f.error }) }),
    !starting && /* @__PURE__ */ jsxs4(Row4, { gap: "sm", wrap: true, children: [
      /* @__PURE__ */ jsx4(Button3, { variant: "solid", onPress: () => void startEpic(f, picked, onOpenChange), children: "Start" }),
      cancelButton
    ] })
  ] });
}

// src/panel/ticket-row.tsx
import { Badge, Box as Box3, Collapsible, KeyValue, Link as Link6, Row as Row5, Stack as Stack5, Text as Text6, read as read4, update as update4 } from "orca";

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
var foldedLine = (t, now) => [t.status, stateLine(t, now)].filter(Boolean).join(" \xB7 ") || null;
function stateLine(t, now) {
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

// src/panel/pr-parts.tsx
import { Link as Link5, Text as Text5 } from "orca";
import { Fragment, jsx as jsx5, jsxs as jsxs5 } from "orca/jsx-runtime";
function PrParts({ pr, checksOnly = false }) {
  const parts = prSegments(pr).filter((s) => !checksOnly || s.text !== pr.state && s.text !== pr.review);
  return /* @__PURE__ */ jsxs5(Fragment, { children: [
    /* @__PURE__ */ jsx5(Link5, { href: pr.url, children: `PR #${pr.number}` }),
    parts.map((s) => /* @__PURE__ */ jsx5(Text5, { size: "xs", tone: s.tone, children: s.text }, s.text))
  ] });
}

// src/panel/ticket-row.tsx
import { jsx as jsx6, jsxs as jsxs6 } from "orca/jsx-runtime";
var TITLE_MIN_WIDTH = 180;
var TITLE_BASIS = "0%";
function LinksRow({ ticket }) {
  return /* @__PURE__ */ jsxs6(Row5, { gap: "sm", align: "center", wrap: true, children: [
    /* @__PURE__ */ jsx6(Link6, { href: ticket.url, children: "Issue" }),
    ticket.prs.map((pr) => /* @__PURE__ */ jsx6(PrParts, { pr }, pr.number))
  ] });
}
function Blockers({ ticket, epic }) {
  if (ticket.blockers.length === 0) return null;
  return /* @__PURE__ */ jsxs6(Row5, { gap: "sm", align: "center", wrap: true, children: [
    /* @__PURE__ */ jsx6(Text6, { muted: true, size: "xs", children: "Blocked by" }),
    ticket.blockers.map((b) => /* @__PURE__ */ jsx6(Link6, { href: issueUrl(b, epic), children: `#${numberOf(b)}` }, b))
  ] });
}
function Detail({ ticket, epic, now }) {
  const rec = read4(repliesAtom)[ticket.id];
  const items = detailItems(ticket, epic, now);
  const replied = currentOf(ticket, rec);
  if (replied && modeOf(ticket, rec, now) === "sent") {
    const at = items.findIndex((i) => i.label === "Branch");
    const sent = { label: "Reply sent", value: now - replied.at < 6e4 ? "just now" : `${ago(new Date(replied.at).toISOString(), now)} ago` };
    items.splice(at < 0 ? items.length : at, 0, sent);
  }
  const note = ticket.state !== "Failed" ? ticket.retry.firstError : null;
  const details = read4(openDetailsAtom)[ticket.id] ?? false;
  return /* @__PURE__ */ jsxs6(Stack5, { gap: "sm", children: [
    /* @__PURE__ */ jsx6(LinksRow, { ticket }),
    /* @__PURE__ */ jsx6(Blockers, { ticket, epic }),
    note && /* @__PURE__ */ jsx6(Text6, { size: "xs", children: `First try failed: ${note}` }),
    ticket.state === "Failed" && ticket.error && /* @__PURE__ */ jsx6(Text6, { size: "xs", tone: "danger", children: ticket.error }),
    (ticket.state === "Failed" || ticket.state === "Stuck") && ticket.hasSession && /* @__PURE__ */ jsx6(LaneLink, { ticketId: ticket.id, place: "row" }),
    /* @__PURE__ */ jsx6(ReplyBox, { ticket, epic, now }),
    items.length > 0 && /* @__PURE__ */ jsx6(Collapsible, { title: "Details", open: details, onChange: (o) => update4(openDetailsAtom, (m) => ({ ...m, [ticket.id]: o })), children: /* @__PURE__ */ jsx6(KeyValue, { label: `Ticket ${labelOf(ticket.id)}`, items }) })
  ] });
}
function TicketRow({ ticket, epic, open: open2, onOpenChange, now }) {
  const line = foldedLine(ticket, now);
  return /* @__PURE__ */ jsxs6(Row5, { gap: "sm", align: "start", wrap: true, children: [
    /* @__PURE__ */ jsx6(Box3, { grow: true, width: TITLE_BASIS, minWidth: TITLE_MIN_WIDTH, children: /* @__PURE__ */ jsx6(Collapsible, { title: `${labelOf(ticket.id)} ${ticket.title}`, description: open2 && hiddenWhenOpen(ticket, line) ? void 0 : line ?? void 0, open: open2, onChange: onOpenChange, children: /* @__PURE__ */ jsx6(Detail, { ticket, epic, now }) }) }),
    /* @__PURE__ */ jsx6(Box3, { paddingY: "sm", children: /* @__PURE__ */ jsx6(Badge, { tone: stateTone(ticket.state), children: ticket.state }) })
  ] });
}

// src/panel/activity-tab.tsx
import { Badge as Badge2, Link as Link7, List, ListItem, RelativeTime as RelativeTime2, Row as Row6, Text as Text7 } from "orca";

// src/model/types.ts
var isRunEvent = (e) => "runId" in e;

// src/panel/activity-tab.tsx
import { jsx as jsx7, jsxs as jsxs7 } from "orca/jsx-runtime";
var ACTIVITY_MAX = 50;
function ActivityTab({ model }) {
  const state = new Map([...model.epics.flatMap((e) => e.tickets.map((t) => [t.id, t.state])), ...model.runs.map((r) => [r.id, r.state])]);
  const runs = new Map(model.runs.map((r) => [r.id, r]));
  const events = [...model.activity].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, ACTIVITY_MAX);
  return /* @__PURE__ */ jsx7(List, { children: events.map((ev, i) => {
    const run = isRunEvent(ev) ? runs.get(ev.runId) : void 0;
    const name = isRunEvent(ev) ? run ? shortName(run) : ev.runId.startsWith("task:") ? "task" : `#${numberOf(ev.runId)}` : labelOf(ev.epicId);
    const href = isRunEvent(ev) ? run?.url ?? void 0 : model.epics.find((e) => e.id === ev.epicId)?.url;
    const who = isRunEvent(ev) ? ev.runId : ev.ticketId;
    return /* @__PURE__ */ jsx7(ListItem, { title: isRunEvent(ev) ? runEventLine(ev) : eventLine(ev), children: /* @__PURE__ */ jsxs7(Row6, { gap: "xs", align: "center", children: [
      /* @__PURE__ */ jsx7(RelativeTime2, { at: Date.parse(ev.at), muted: true }),
      /* @__PURE__ */ jsx7(Text7, { muted: true, size: "xs", children: "\xB7" }),
      href ? /* @__PURE__ */ jsx7(Link7, { href, children: name }) : /* @__PURE__ */ jsx7(Text7, { muted: true, size: "xs", children: name }),
      ev.type === "Needs you" && who && state.get(who) === "Needs you" && /* @__PURE__ */ jsx7(Badge2, { tone: "warning", children: "Needs you" })
    ] }) }, `${ev.at}-${ev.type}-${who ?? (isRunEvent(ev) ? "" : ev.epicId)}-${i}`);
  }) });
}

// src/panel/lanes-tab.tsx
import { Badge as Badge3, Box as Box4, Collapsible as Collapsible2, KeyValue as KeyValue2, Link as Link8, Row as Row7, Stack as Stack6, Text as Text8, read as read5, update as update5 } from "orca";

// src/panel/run-card/derive.ts
var title = (r) => r.kind === "issue" ? `#${r.number} ${r.title}` : r.title;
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
function progressOf(r) {
  if (!r.steps.length || finished(r) || r.state === "Stopped") return null;
  const done = r.steps.length - left(r);
  if (done === r.steps.length) return { label: `All ${r.steps.length} steps done`, value: 100, bar: false };
  return { label: `${done} of ${r.steps.length} steps done`, value: Math.round(100 * done / r.steps.length), bar: true };
}
var NOW_STATES = ["Running", "PR open", "In review", "Merge-ready", "Stuck"];
function nowLine(r, now) {
  if (!NOW_STATES.includes(r.state)) return null;
  const doing = r.steps.find((s) => s.state === "Doing");
  if (doing) return `Now: ${doing.title}${r.state !== "Stuck" && doing.startedAt ? ` \xB7 ${ago(doing.startedAt, now)}` : ""}`;
  const next = r.steps.find((s) => s.state === "To do");
  return next ? `Next: ${next.title}` : null;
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
function foldedLine2(r, now) {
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

// src/panel/lanes-tab.tsx
import { jsx as jsx8, jsxs as jsxs8 } from "orca/jsx-runtime";
function LaneFacts({ lane, now }) {
  const line = laneLine(lane, now);
  const pr = lane.prs.find((p) => p.state === "Open" || p.state === "Draft");
  if (!line && !pr) return null;
  return /* @__PURE__ */ jsxs8(Row7, { gap: "sm", align: "center", wrap: true, children: [
    line && /* @__PURE__ */ jsx8(Text8, { size: "xs", muted: !line.tone, tone: line.tone, children: line.text }),
    pr && /* @__PURE__ */ jsx8(PrParts, { pr, checksOnly: true })
  ] });
}
function LaneRow({ lane, now }) {
  const open2 = read5(openLanesAtom)[lane.key] ?? false;
  const profile = profileLine(lane.profile);
  return /* @__PURE__ */ jsxs8(Stack6, { gap: "xs", children: [
    /* @__PURE__ */ jsxs8(Row7, { gap: "sm", align: "start", wrap: true, children: [
      /* @__PURE__ */ jsx8(Box4, { grow: true, width: "0%", minWidth: 180, children: /* @__PURE__ */ jsx8(Collapsible2, { title: lane.title, open: open2, onChange: (o) => update5(openLanesAtom, (m) => ({ ...m, [lane.key]: o })), children: /* @__PURE__ */ jsxs8(Stack6, { gap: "sm", children: [
        /* @__PURE__ */ jsx8(LaneFacts, { lane, now }),
        profile && /* @__PURE__ */ jsx8(KeyValue2, { items: [{ label: "Profile", value: profile }] }),
        lane.session && /* @__PURE__ */ jsx8(SessionLink, { input: lane.session, place: "lanes", label: "Open lane session" })
      ] }) }) }),
      /* @__PURE__ */ jsx8(Box4, { paddingY: "sm", children: /* @__PURE__ */ jsx8(Badge3, { tone: stateTone(lane.state), children: lane.state }) })
    ] }),
    !open2 && /* @__PURE__ */ jsx8(LaneFacts, { lane, now })
  ] });
}
var groupLine = (e) => `${labelOf(e.id)} \xB7 ${e.counts.merged} of ${e.counts.total} merged`;
function LanesTab({ epics, runs = [], lanes, now }) {
  return /* @__PURE__ */ jsxs8(Stack6, { gap: "md", children: [
    /* @__PURE__ */ jsx8(Text8, { muted: true, size: "xs", children: lanesInUse(lanes) }),
    epics.map((epic) => {
      const { cards, queued } = lanesOf(epic);
      return /* @__PURE__ */ jsxs8(Stack6, { gap: "sm", children: [
        /* @__PURE__ */ jsx8(Text8, { muted: true, size: "xs", children: groupLine(epic) }),
        cards.map((t) => /* @__PURE__ */ jsx8(LaneRow, { lane: { ...t, key: t.id, title: `${labelOf(t.id)} ${t.title}`, session: t.hasSession ? { kind: "lane", ticketId: t.id } : null }, now }, t.id)),
        queued.map((t) => /* @__PURE__ */ jsxs8(Row7, { gap: "sm", align: "center", wrap: true, children: [
          /* @__PURE__ */ jsx8(Badge3, { tone: "neutral", children: "Queued" }),
          /* @__PURE__ */ jsxs8(Text8, { size: "xs", muted: true, children: [
            /* @__PURE__ */ jsx8(Link8, { href: t.url, children: labelOf(t.id) }),
            " starts when a lane is free"
          ] })
        ] }, t.id))
      ] }, epic.id);
    }),
    runs.filter((r) => r.lanes.length > 0).map((run) => /* @__PURE__ */ jsxs8(Stack6, { gap: "sm", children: [
      /* @__PURE__ */ jsx8(Text8, { muted: true, size: "xs", children: `${shortName(run)} \xB7 ${plural(run.lanes.length, "lane")}` }),
      run.lanes.map((l) => /* @__PURE__ */ jsx8(LaneRow, { lane: { ...l, key: `${run.id}:${l.id}`, title: laneName(run, l), session: l.hasSession ? { kind: "lane", runId: run.id, laneId: l.id } : null }, now }, l.id))
    ] }, run.id))
  ] });
}

// src/panel/run-card.tsx
import { Badge as Badge4, Box as Box5, Button as Button4, atom as atom5, Callout as Callout4, Collapsible as Collapsible3, KeyValue as KeyValue3, Link as Link9, List as List2, ListItem as ListItem2, Progress, Row as Row8, Skeleton, Stack as Stack7, Text as Text9, Textarea as Textarea3, plugin as plugin5, read as read6, set as set4, update as update6 } from "orca";
import { jsx as jsx9, jsxs as jsxs9 } from "orca/jsx-runtime";
var RUNS_SHOWN = 2;
var settle2 = (p) => p.catch(() => void 0);
var removeErrorAtom = atom5({});
var removeError = (id, reason) => update6(removeErrorAtom, ({ [id]: _, ...rest }) => reason === null ? rest : { ...rest, [id]: reason });
var remove2 = (run) => plugin5.request("run.remove", { runId: run.id }).then(
  () => (removeError(run.id, null), settle2(plugin5.request("epics.get", {}).then((m) => set4(modelAtom, m)))),
  (e) => removeError(run.id, `Couldn't remove it from the panel: ${e instanceof Error ? e.message : String(e)}`)
);
var fold = (run, open2) => update6(openRunsAtom, (m) => ({ ...m, [run.id]: { open: open2, state: run.state, askedAt: run.question?.askedAt ?? null } }));
var refresh = () => settle2(plugin5.request("epics.refresh", {}).then((m) => set4(modelAtom, m)));
var OpenSession = ({ run }) => run.hasSession ? /* @__PURE__ */ jsx9(SessionLink, { input: { kind: "run", runId: run.id }, place: "run", label: "Open session" }) : null;
function Reply({ run, now }) {
  const rec = read6(repliesAtom)[run.id];
  const mode = modeOf(run, rec, now);
  const text = currentOf(run, rec)?.text ?? "";
  const sending = mode === "sending";
  return /* @__PURE__ */ jsxs9(Stack7, { gap: "sm", children: [
    mode === "failed" && /* @__PURE__ */ jsx9(Text9, { size: "xs", tone: "danger", children: "Reply not sent. The session didn't respond." }),
    /* @__PURE__ */ jsx9(Textarea3, { label: `Reply to ${shortName(run)}`, labelHidden: true, placeholder: "Reply", rows: 2, value: text, disabled: sending, invalid: mode === "empty", onChange: (v) => draft(run.id, v, run.question?.askedAt ?? "") }),
    mode === "empty" && /* @__PURE__ */ jsx9(Text9, { size: "xs", tone: "danger", children: "Write a reply first" }),
    /* @__PURE__ */ jsxs9(Row8, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx9(Button4, { size: "sm", disabled: sending, onPress: () => void send(run, text, true), children: sending ? "Sending\u2026" : mode === "failed" ? "Try again" : "Send reply" }),
      /* @__PURE__ */ jsx9(OpenSession, { run })
    ] })
  ] });
}
function StateCallout({ run, now }) {
  const c = calloutOf(run, now);
  if (!c) return null;
  return /* @__PURE__ */ jsx9(Callout4, { tone: c.tone, icon: c.tone === "danger" ? "error" : "warning", title: c.text, children: run.state === "Needs you" && run.question?.replySupported ? /* @__PURE__ */ jsx9(Reply, { run, now }) : /* @__PURE__ */ jsx9(OpenSession, { run }) });
}
function LinksRow2({ run, now }) {
  const outcome = outcomeOf(run, now);
  if (outcome) {
    return /* @__PURE__ */ jsxs9(Row8, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx9(Link9, { href: outcome.pr.url, children: `PR #${outcome.pr.number}` }),
      /* @__PURE__ */ jsx9(Text9, { size: "xs", muted: true, children: outcome.text })
    ] });
  }
  const pr = run.lanes.length ? void 0 : run.prs[0];
  if (!run.url && !pr) return null;
  return /* @__PURE__ */ jsxs9(Row8, { gap: "sm", align: "center", wrap: true, children: [
    run.url && /* @__PURE__ */ jsx9(Link9, { href: run.url, children: "Issue" }),
    pr && /* @__PURE__ */ jsx9(PrParts, { pr })
  ] });
}
function Lanes({ run }) {
  return /* @__PURE__ */ jsxs9(Stack7, { gap: "xs", children: [
    /* @__PURE__ */ jsx9(Text9, { muted: true, size: "xs", children: plural(run.lanes.length, "lane") }),
    run.lanes.map((l) => {
      const pr = l.prs.find((p) => p.state === "Open" || p.state === "Draft");
      return /* @__PURE__ */ jsxs9(Stack7, { gap: "xs", children: [
        /* @__PURE__ */ jsxs9(Row8, { gap: "sm", align: "center", wrap: true, children: [
          /* @__PURE__ */ jsx9(Text9, { size: "xs", children: laneName(run, l) }),
          /* @__PURE__ */ jsx9(Badge4, { tone: stateTone(l.state), children: l.state })
        ] }),
        pr && /* @__PURE__ */ jsx9(Row8, { gap: "sm", align: "center", wrap: true, children: /* @__PURE__ */ jsx9(PrParts, { pr, checksOnly: true }) })
      ] }, l.id);
    })
  ] });
}
var STEP_TONE = { Doing: "accent", Blocked: "neutral", Failed: "danger" };
function Steps({ run, now }) {
  return /* @__PURE__ */ jsx9(List2, { label: "Steps", children: run.steps.map((s) => /* @__PURE__ */ jsx9(ListItem2, { title: s.title, description: stepNote(s, now) ?? void 0, icon: s.state === "Done" ? "check" : void 0, children: s.state in STEP_TONE ? /* @__PURE__ */ jsx9(Badge4, { tone: STEP_TONE[s.state], children: s.state }) : /* @__PURE__ */ jsx9(Text9, { muted: true, size: "xs", children: s.state }) }, s.id)) });
}
function Body2({ run, now, withLanes, stale }) {
  const steps = read6(openStepsAtom)[run.id] ?? false;
  const progress = progressOf(run);
  const next = nowLine(run, now);
  const sent = modeOf(run, read6(repliesAtom)[run.id], now) === "sent";
  const loading2 = isLoading(run);
  const quiet = !loading2 && !run.steps.length;
  const sessionHere = !calloutOf(run, now) && !quiet;
  const details = detailsOf(run, now);
  return /* @__PURE__ */ jsxs9(Stack7, { gap: "sm", children: [
    stale && staleLine(run, now) && // shortcut: Text takes no icon, so the stale line is warning text without the warning glyph (§12b).
    /* @__PURE__ */ jsxs9(Row8, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx9(Text9, { size: "xs", tone: "warning", children: staleLine(run, now) }),
      /* @__PURE__ */ jsx9(Link9, { onPress: () => void refresh(), children: "Try again" })
    ] }),
    sent && /* @__PURE__ */ jsx9(Text9, { size: "xs", tone: "success", children: "Reply sent." }),
    /* @__PURE__ */ jsx9(StateCallout, { run, now }),
    /* @__PURE__ */ jsx9(LinksRow2, { run, now }),
    loading2 && /* @__PURE__ */ jsxs9(Stack7, { gap: "xs", children: [
      /* @__PURE__ */ jsx9(Skeleton, { shape: "text", lines: 2, label: "Loading steps" }),
      /* @__PURE__ */ jsx9(Text9, { muted: true, size: "xs", children: "Loading steps" })
    ] }),
    quiet && /* @__PURE__ */ jsxs9(Row8, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx9(Text9, { size: "xs", children: "This session reports no steps." }),
      /* @__PURE__ */ jsx9(OpenSession, { run })
    ] }),
    progress && (progress.bar ? /* @__PURE__ */ jsx9(Progress, { label: progress.label, value: progress.value }) : /* @__PURE__ */ jsx9(Text9, { size: "xs", children: progress.label })),
    next && !steps && /* @__PURE__ */ jsx9(Text9, { size: "xs", children: next }),
    withLanes && run.lanes.length > 0 && /* @__PURE__ */ jsx9(Lanes, { run }),
    (run.steps.length > 0 || sessionHere && run.hasSession) && /* @__PURE__ */ jsxs9(Row8, { gap: "md", align: "center", wrap: true, children: [
      run.steps.length > 0 && /* @__PURE__ */ jsx9(Link9, { onPress: () => update6(openStepsAtom, (m) => ({ ...m, [run.id]: !steps })), children: steps ? "Hide steps" : `Show ${run.steps.length} steps` }),
      sessionHere && /* @__PURE__ */ jsx9(OpenSession, { run })
    ] }),
    steps && /* @__PURE__ */ jsx9(Steps, { run, now }),
    steps && details.length > 0 && /* @__PURE__ */ jsx9(KeyValue3, { label: "Details", items: details }),
    removable(run) && /* @__PURE__ */ jsxs9(Stack7, { gap: "xs", children: [
      /* @__PURE__ */ jsx9(Row8, { children: /* @__PURE__ */ jsx9(Button4, { size: "xs", variant: "outline", onPress: () => void remove2(run), children: "Remove from panel" }) }),
      read6(removeErrorAtom)[run.id] && /* @__PURE__ */ jsx9(Text9, { size: "xs", tone: "danger", children: read6(removeErrorAtom)[run.id] })
    ] })
  ] });
}
function RunCard({ run, open: open2, now, withLanes, stale }) {
  const badge = badgeOf(run);
  const line = open2 ? stale ? null : ageLine(run, now) : stale && staleLine(run, now) || (foldedLine2(run, now) ?? ageLine(run, now));
  return /* @__PURE__ */ jsx9(Box5, { border: true, radius: "md", padding: "sm", children: /* @__PURE__ */ jsxs9(Row8, { gap: "sm", align: "start", wrap: true, children: [
    /* @__PURE__ */ jsx9(Box5, { grow: true, width: "0%", minWidth: 180, children: /* @__PURE__ */ jsx9(Collapsible3, { title: title(run), description: line ?? void 0, open: open2, onChange: (o) => fold(run, o), children: /* @__PURE__ */ jsx9(Body2, { run, now, withLanes, stale }) }) }),
    /* @__PURE__ */ jsx9(Box5, { paddingY: "sm", children: /* @__PURE__ */ jsx9(Badge4, { tone: badge.tone, children: badge.text }) })
  ] }) });
}
function runView(runs, epics) {
  const sorted = sortRuns(runs);
  const toggles = read6(openRunsAtom);
  const byRule = openRunId(sorted, epics);
  const all = read6(moreRunsAtom) || sorted.length <= RUNS_SHOWN;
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
  return /* @__PURE__ */ jsxs9(Stack7, { gap: "sm", children: [
    shown.map((r) => /* @__PURE__ */ jsx9(RunCard, { run: r, open: isOpen(r), now, withLanes: epics.length === 0, stale: !allFail && !!r.readError }, r.id)),
    hidden.length > 0 && /* @__PURE__ */ jsx9(Row8, { children: /* @__PURE__ */ jsx9(Link9, { onPress: () => set4(moreRunsAtom, true), children: moreLine(hidden) }) })
  ] });
}

// src/panel/shell.tsx
import { Fragment as Fragment2, jsx as jsx10, jsxs as jsxs10 } from "orca/jsx-runtime";
var isFirstLoad = (e) => e.lastReadAt === null && e.tickets.length === 0;
var mergedLine = (e) => `${e.counts.merged} of ${e.counts.total} merged`;
var lanesLine = (e) => `${e.counts.activeLanes} of ${e.counts.cap} lanes active`;
var percent = (e) => e.counts.total ? Math.round(100 * e.counts.merged / e.counts.total) : 0;
var loading = (e) => /* @__PURE__ */ jsx10(Spinner3, { label: `Loading ${labelOf(e.id)} from ${trackerName(e)}\u2026` });
function goTo(epic, ticket) {
  set5(tabAtom, "tickets");
  update7(openEpicsAtom, (m) => ({ ...m, [epic.id]: true }));
  update7(openTicketsAtom, (m) => ({ ...m, [ticket.id]: true }));
}
function GoTo({ epic, ticket, button, label }) {
  return button ? /* @__PURE__ */ jsx10(Button5, { size: "xs", variant: "outline", onPress: () => goTo(epic, ticket), children: label }) : /* @__PURE__ */ jsx10(Row9, { children: /* @__PURE__ */ jsx10(Link10, { onPress: () => goTo(epic, ticket), children: label }) });
}
function Alerts({ epics, now }) {
  const many = epics.length > 1;
  const { asks, failed: failed2 } = callouts(epics);
  const where = (e) => many ? ` \xB7 in ${labelOf(e.id)}` : "";
  return /* @__PURE__ */ jsxs10(Stack8, { gap: "sm", children: [
    asks.map(({ epic, ticket }) => /* @__PURE__ */ jsx10(Callout5, { tone: "warning", icon: "warning", title: many ? `${labelOf(ticket.id)} ${ticket.title}${where(epic)}` : `${labelOf(ticket.id)} needs you`, children: /* @__PURE__ */ jsxs10(Stack8, { gap: "xs", children: [
      many && /* @__PURE__ */ jsx10(Text10, { muted: true, size: "xs", children: askedLine(ticket, now) ?? "" }),
      many && /* @__PURE__ */ jsx10(Text10, { size: "xs", children: clamp(ticket.question?.text ?? "") }),
      /* @__PURE__ */ jsx10(GoTo, { epic, ticket, button: many, label: "Reply" })
    ] }) }, ticket.id)),
    failed2.map(({ epic, ticket }) => /* @__PURE__ */ jsx10(Callout5, { tone: "danger", icon: "error", title: `${labelOf(ticket.id)} failed${where(epic)}`, children: /* @__PURE__ */ jsx10(GoTo, { epic, ticket, button: false, label: "See why" }) }, ticket.id))
  ] });
}
function Tickets({ epic, now }) {
  const openTickets = read7(openTicketsAtom);
  return /* @__PURE__ */ jsx10(Stack8, { gap: "sm", children: [...epic.tickets].sort((a, b) => a.number - b.number).map((t) => /* @__PURE__ */ jsx10(TicketRow, { ticket: t, epic, now, open: openTickets[t.id] ?? false, onOpenChange: (o) => update7(openTicketsAtom, (m) => ({ ...m, [t.id]: o })) }, t.id)) });
}
function Group({ epic, index, now }) {
  const open2 = read7(openEpicsAtom)[epic.id] ?? index === 0;
  return /* @__PURE__ */ jsx10(Collapsible4, { title: foldedTitle(epic), description: epic.end === "running" ? `${mergedLine(epic)} \xB7 ${lanesLine(epic)}` : mergedLine(epic), open: open2, onChange: (o) => update7(openEpicsAtom, (m) => ({ ...m, [epic.id]: o })), children: isFirstLoad(epic) ? loading(epic) : /* @__PURE__ */ jsxs10(Stack8, { gap: "sm", children: [
    /* @__PURE__ */ jsx10(EpicEnd, { epic }),
    /* @__PURE__ */ jsx10(Progress2, { label: mergedLine(epic), value: percent(epic) }),
    /* @__PURE__ */ jsx10(Tickets, { epic, now })
  ] }) });
}
function TicketsTab({ epics, now }) {
  if (epics.length === 1) return /* @__PURE__ */ jsx10(Tickets, { epic: epics[0], now });
  return /* @__PURE__ */ jsx10(Stack8, { gap: "sm", children: epics.map((e, i) => /* @__PURE__ */ jsx10(Group, { epic: e, index: i, now }, e.id)) });
}
function useStart(epics) {
  return { runningEpicIds: epics.map((e) => e.id), open: read7(startOpenAtom), onOpenChange: (o) => set5(startOpenAtom, o) };
}
var StartButton = ({ start }) => start.open || read7(formAtom).open ? null : /* @__PURE__ */ jsx10(StartEpic, { ...start, placement: "button" });
function Badges({ epics, runs = [] }) {
  const { isOpen } = runView(runs, epics);
  const asks = foldedAsks(epics, read7(openTicketsAtom), read7(openEpicsAtom), read7(tabAtom) === "tickets") + runs.filter((r) => r.state === "Needs you" && !isOpen(r)).length;
  const failed2 = totals(epics).failed + runs.filter((r) => r.state === "Failed").length;
  return /* @__PURE__ */ jsxs10(Fragment2, { children: [
    asks > 0 && /* @__PURE__ */ jsx10(Badge5, { tone: "warning", children: `${asks} needs you` }),
    failed2 > 0 && /* @__PURE__ */ jsx10(Badge5, { tone: "danger", children: `${failed2} failed` })
  ] });
}
function Header({ epics }) {
  const start = useStart(epics);
  const [one] = epics;
  if (epics.length > 1) {
    return /* @__PURE__ */ jsxs10(Stack8, { gap: "sm", children: [
      /* @__PURE__ */ jsxs10(Row9, { gap: "sm", align: "center", wrap: true, children: [
        /* @__PURE__ */ jsx10(Heading, { level: 3, children: `${epics.length} epics` }),
        /* @__PURE__ */ jsx10(Badges, { epics })
      ] }),
      /* @__PURE__ */ jsx10(StartButton, { start })
    ] });
  }
  return /* @__PURE__ */ jsxs10(Stack8, { gap: "sm", children: [
    /* @__PURE__ */ jsx10(Heading, { level: 3, children: epicTitle(one) }),
    /* @__PURE__ */ jsx10(Row9, { children: /* @__PURE__ */ jsx10(Link10, { href: one.url, children: `${labelOf(one.id)} on ${trackerName(one)}` }) }),
    !isFirstLoad(one) && /* @__PURE__ */ jsx10(Progress2, { label: mergedLine(one), value: percent(one) }),
    !isFirstLoad(one) && /* @__PURE__ */ jsxs10(Row9, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx10(Badges, { epics }),
      /* @__PURE__ */ jsx10(Text10, { muted: true, size: "xs", children: lanesLine(one) }),
      /* @__PURE__ */ jsx10(StartButton, { start })
    ] })
  ] });
}
function Empty({ start }) {
  const formOpen = start.open || read7(formAtom).open;
  return /* @__PURE__ */ jsxs10(Stack8, { gap: "md", children: [
    /* @__PURE__ */ jsxs10(Row9, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx10(Heading, { level: 3, children: "Activity" }),
      /* @__PURE__ */ jsx10(StartButton, { start })
    ] }),
    /* @__PURE__ */ jsx10(StartEpic, { ...start, placement: "form" }),
    !formOpen && /* @__PURE__ */ jsx10(Text10, { muted: true, children: "No activity yet. Press Start to run an epic, an issue or a task." })
  ] });
}
function RunAlerts({ runs, epics }) {
  const { isOpen } = runView(runs, epics);
  const folded = runs.filter((r) => !isOpen(r));
  return /* @__PURE__ */ jsxs10(Fragment2, { children: [
    folded.filter((r) => r.state === "Needs you").map((r) => /* @__PURE__ */ jsx10(Callout5, { tone: "warning", icon: "warning", title: `${shortName(r)} needs you`, children: /* @__PURE__ */ jsx10(Row9, { children: /* @__PURE__ */ jsx10(Link10, { onPress: () => goToRun(r), children: "Reply" }) }) }, r.id)),
    folded.filter((r) => r.state === "Failed").map((r) => /* @__PURE__ */ jsx10(Callout5, { tone: "danger", icon: "error", title: `${shortName(r)} failed`, children: /* @__PURE__ */ jsx10(Row9, { children: /* @__PURE__ */ jsx10(Link10, { onPress: () => goToRun(r), children: "See why" }) }) }, r.id))
  ] });
}
function RunsReadError({ runs, now }) {
  if (!runs.every((r) => r.readError)) return null;
  const reads = runs.map((r) => r.lastReadAt).filter((t) => t !== null).sort();
  const source = sourceName(runs[0].readError?.source);
  return /* @__PURE__ */ jsx10(Callout5, { tone: "warning", icon: "warning", title: `Couldn't reach ${source}.${reads.length ? ` Showing data from ${ago(reads[0], now)} ago.` : ""}`, children: /* @__PURE__ */ jsx10(Button5, { size: "xs", variant: "outline", onPress: () => void plugin6.request("epics.refresh", {}).then((m) => set5(modelAtom, m), () => void 0), children: "Try again" }) });
}
function EpicTabs({ epics, model, now }) {
  const tab = read7(tabAtom);
  const [one] = epics;
  return /* @__PURE__ */ jsxs10(Stack8, { gap: "md", children: [
    epics.length === 1 && /* @__PURE__ */ jsxs10(Stack8, { gap: "sm", children: [
      /* @__PURE__ */ jsx10(Heading, { level: 3, children: epicTitle(one) }),
      /* @__PURE__ */ jsx10(Row9, { children: /* @__PURE__ */ jsx10(Link10, { href: one.url, children: `${labelOf(one.id)} on ${trackerName(one)}` }) }),
      isFirstLoad(one) ? loading(one) : /* @__PURE__ */ jsx10(Progress2, { label: mergedLine(one), value: percent(one) }),
      !isFirstLoad(one) && /* @__PURE__ */ jsx10(Text10, { muted: true, size: "xs", children: lanesLine(one) }),
      /* @__PURE__ */ jsx10(ReadError, { epics, now }),
      /* @__PURE__ */ jsx10(EpicEnd, { epic: one })
    ] }),
    epics.length > 1 && /* @__PURE__ */ jsx10(ReadError, { epics, now }),
    /* @__PURE__ */ jsxs10(Tabs2, { label: "Panel", value: tab, onChange: (v) => set5(tabAtom, v), children: [
      /* @__PURE__ */ jsx10(Tab2, { value: "tickets", label: "Tickets" }),
      /* @__PURE__ */ jsx10(Tab2, { value: "lanes", label: "Lanes" }),
      /* @__PURE__ */ jsx10(Tab2, { value: "activity", label: "Activity" })
    ] }),
    tab === "tickets" && /* @__PURE__ */ jsx10(TicketsTab, { epics, now }),
    tab === "lanes" && /* @__PURE__ */ jsx10(LanesTab, { epics, runs: model.runs, lanes: model.lanes, now }),
    tab === "activity" && /* @__PURE__ */ jsx10(ActivityTab, { model })
  ] });
}
function WithRuns({ model, epics, now }) {
  const start = useStart(epics);
  return /* @__PURE__ */ jsxs10(Stack8, { gap: "md", children: [
    /* @__PURE__ */ jsxs10(Row9, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx10(Heading, { level: 3, children: "Activity" }),
      /* @__PURE__ */ jsx10(Badges, { epics, runs: model.runs }),
      /* @__PURE__ */ jsx10(StartButton, { start })
    ] }),
    /* @__PURE__ */ jsx10(RunsReadError, { runs: model.runs, now }),
    /* @__PURE__ */ jsx10(StartEpic, { ...start, placement: "form" }),
    /* @__PURE__ */ jsxs10(Stack8, { gap: "sm", children: [
      /* @__PURE__ */ jsx10(Alerts, { epics, now }),
      /* @__PURE__ */ jsx10(RunAlerts, { runs: model.runs, epics })
    ] }),
    /* @__PURE__ */ jsx10(RunList, { runs: model.runs, epics, now, allFail: model.runs.every((r) => r.readError) }),
    epics.length > 0 && /* @__PURE__ */ jsx10(EpicTabs, { epics, model, now })
  ] });
}
function Shell() {
  const model = read7(modelAtom);
  const tab = read7(tabAtom);
  const start = useStart(model?.epics ?? []);
  const now = Date.now();
  if (!model) return /* @__PURE__ */ jsx10(Spinner3, { label: "Loading", labelHidden: true });
  if (model.epics.length === 0 && model.runs.length === 0) return /* @__PURE__ */ jsx10(Empty, { start });
  const epics = finishedLast([...model.epics].sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? "")));
  if (model.runs.length > 0) return /* @__PURE__ */ jsx10(WithRuns, { model, epics, now });
  if (epics.length === 1 && isFirstLoad(epics[0])) {
    return /* @__PURE__ */ jsxs10(Stack8, { gap: "md", children: [
      /* @__PURE__ */ jsx10(Header, { epics }),
      loading(epics[0])
    ] });
  }
  return /* @__PURE__ */ jsxs10(Stack8, { gap: "md", children: [
    /* @__PURE__ */ jsx10(Header, { epics }),
    /* @__PURE__ */ jsx10(ReadError, { epics, now }),
    epics.length === 1 && /* @__PURE__ */ jsx10(EpicEnd, { epic: epics[0] }),
    /* @__PURE__ */ jsx10(StartEpic, { ...start, placement: "form" }),
    /* @__PURE__ */ jsxs10(Tabs2, { label: "Panel", value: tab, onChange: (v) => set5(tabAtom, v), children: [
      /* @__PURE__ */ jsx10(Tab2, { value: "tickets", label: "Tickets" }),
      /* @__PURE__ */ jsx10(Tab2, { value: "lanes", label: "Lanes" }),
      /* @__PURE__ */ jsx10(Tab2, { value: "activity", label: "Activity" })
    ] }),
    tab === "tickets" && /* @__PURE__ */ jsxs10(Stack8, { gap: "md", children: [
      /* @__PURE__ */ jsx10(Alerts, { epics, now }),
      /* @__PURE__ */ jsx10(TicketsTab, { epics, now })
    ] }),
    tab === "lanes" && /* @__PURE__ */ jsx10(LanesTab, { epics, lanes: model.lanes, now }),
    tab === "activity" && /* @__PURE__ */ jsx10(ActivityTab, { model })
  ] });
}

// src/panel.tsx
import { jsx as jsx11 } from "orca/jsx-runtime";
var withRuns = (m) => m.runs ? m : { ...m, runs: [] };
function setup(ctx) {
  setupStartEpic(ctx);
  const show = (model) => {
    set6(modelAtom, withRuns(model));
    pruneReplies(withRuns(model));
  };
  ctx.subscriptions.push(plugin7.on("epics.changed", show));
  plugin7.request("epics.get", {}).then(
    (model) => {
      if (!ctx.signal.aborted) show(model);
    },
    // shortcut: a failed first read shows no epics; the read-error states are #17's.
    () => ctx.signal.aborted || set6(modelAtom, { epics: [], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] })
  );
}
function Panel() {
  return /* @__PURE__ */ jsx11(Shell, {});
}
export {
  Panel as default,
  setup
};
