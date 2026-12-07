// src/panel.tsx
import { plugin as plugin5, set as set5 } from "orca";

// src/panel/reply-box.tsx
import { Box, Button, Callout, Link, RelativeTime, Row, Spinner, Stack, Text, Textarea, plugin, read, update } from "orca";

// src/model/count.ts
function countEpic(tickets, cap2) {
  const n = (s) => tickets.filter((t) => t.state === s).length;
  return {
    merged: n("Merged"),
    total: tickets.length,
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
    epics: model.epics.map((epic) => {
      if (!epic.tickets.some(open2)) return epic;
      const tickets = epic.tickets.map((t) => open2(t) ? { ...t, state: "Running", question: null } : t);
      return { ...epic, tickets, counts: countEpic(tickets, epic.counts.cap) };
    })
  };
}
function pruned(replies, model, now) {
  const tickets = new Map(model.epics.flatMap((e) => e.tickets).map((t) => [t.id, t]));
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

// src/panel/reply-box.tsx
import { jsx, jsxs } from "orca/jsx-runtime";
var put = (id, rec) => update(repliesAtom, (m) => ({ ...m, [id]: rec }));
var pruneReplies = (model) => update(repliesAtom, (m) => pruned(m, model, Date.now()));
var latest = /* @__PURE__ */ new Map();
async function send(ticket, text) {
  const asked = ticket.question?.askedAt ?? "";
  const token = Date.now();
  const rec = (status) => ({ status, text, at: token, askedAt: asked });
  latest.set(ticket.id, token);
  if (!text.trim()) return put(ticket.id, rec("empty"));
  put(ticket.id, rec("sending"));
  const result = await plugin.request("reply.send", { ticketId: ticket.id, text }).catch(() => ({ sent: false, reason: "" }));
  if (latest.get(ticket.id) !== token) return;
  if (!result.sent) return put(ticket.id, rec("failed"));
  put(ticket.id, rec("sent"));
  update(modelAtom, (m) => m ? answered(m, ticket.id, asked) : m);
}
function ReplyBox({ ticket, epic, now }) {
  const rec = read(repliesAtom)[ticket.id];
  const mode = modeOf(ticket, rec, now);
  if (mode === "none") return null;
  const text = currentOf(ticket, rec)?.text ?? "";
  const openSession = epic.hasOrchestrator ? () => void plugin.request("session.open", { kind: "orchestrator", epicId: epic.id }) : null;
  if (mode === "sent") {
    return /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
      /* @__PURE__ */ jsx(Callout, { tone: "success", icon: "check", title: `Reply sent. #${ticket.number} is running again.` }),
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
        label: `Reply to #${ticket.number}`,
        rows: 3,
        value: text,
        disabled: sending,
        invalid: mode === "empty",
        onChange: (value) => {
          latest.delete(ticket.id);
          put(ticket.id, { status: "draft", text: value, at: Date.now(), askedAt: ticket.question?.askedAt ?? "" });
        }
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
import { Badge as Badge4, Button as Button4, Callout as Callout4, Collapsible as Collapsible3, Heading, Link as Link9, Progress, Row as Row8, Spinner as Spinner3, Stack as Stack7, Tab, Tabs, Text as Text9, read as read6, set as set4, update as update6 } from "orca";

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
async function open(key, ticketId) {
  try {
    const answer = await plugin2.request("session.open", { kind: "lane", ticketId });
    setError(key, answer.opened ? null : answer.reason || "Couldn't open the lane session.");
  } catch {
    setError(key, "Couldn't open the lane session.");
  }
}
function LaneLink({ ticketId, place }) {
  const key = `${place}:${ticketId}`;
  const error = read2(laneErrorAtom)[key];
  return /* @__PURE__ */ jsxs2(Stack2, { gap: "xs", children: [
    /* @__PURE__ */ jsx2(Row2, { children: /* @__PURE__ */ jsx2(Link2, { onPress: () => void open(key, ticketId), children: "Open lane session" }) }),
    error && /* @__PURE__ */ jsx2(Text2, { size: "xs", tone: "warning", children: error })
  ] });
}

// src/panel/shell-derive.ts
var numberOf = (id) => id.slice(id.lastIndexOf("#") + 1);
var epicTitle = (e) => e.title && e.title !== e.id ? `#${numberOf(e.id)} ${e.title}` : `#${numberOf(e.id)}`;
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
var stateTone = (s) => ({ "Needs you": "warning", Failed: "danger", Stuck: "warning", Merged: "success", "Merge-ready": "success", Running: "accent", "In review": "accent", "PR open": "accent", Queued: "neutral", Blocked: "neutral" })[s];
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
  const id = ev.ticketId ? `#${numberOf(ev.ticketId)} ` : "";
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
    case "Needs you":
      return id ? `${id}needs you` : `Epic #${numberOf(ev.epicId)} needs you`;
    case "Lane started":
      return `${id}Lane started`;
    case "Epic started":
      return `Epic #${numberOf(ev.epicId)} started`;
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
    /* @__PURE__ */ jsx3(Text3, { muted: true, size: "xs", children: "This doesn't change the epic in GitHub." })
  ] });
}
function EpicEnd({ epic }) {
  const n = numberOf(epic.id);
  const { merged, total } = epic.counts;
  switch (epic.end) {
    case "done":
      return /* @__PURE__ */ jsx3(Callout2, { tone: "success", icon: "check", title: `#${n} is done. All ${total} tickets are merged.`, children: /* @__PURE__ */ jsx3(Remove, { epic }) });
    case "merge-ready":
      return /* @__PURE__ */ jsx3(Callout2, { tone: "neutral", icon: "info", title: `#${n} is ready to merge. Merge the ${prs(epic.mergeReadyPrs.length)} and the orchestrator closes the epic.`, children: /* @__PURE__ */ jsxs3(Stack3, { gap: "xs", children: [
        /* @__PURE__ */ jsx3(Row3, { gap: "md", wrap: true, children: epic.mergeReadyPrs.map((pr) => /* @__PURE__ */ jsx3(Link3, { href: pr.url, children: `PR #${pr.number} \xB7 #${numberOf(pr.ticketId)}` }, pr.number)) }),
        /* @__PURE__ */ jsx3(Remove, { epic })
      ] }) });
    case "failed": {
      const ticket = epic.tickets.find((t) => t.id === epic.failed?.ticketId);
      const pr = ticket?.prs[0];
      return /* @__PURE__ */ jsx3(Callout2, { tone: "warning", icon: "warning", title: `#${n} ended: ${merged} of ${total} merged${ticket ? `, #${ticket.number} failed` : ""}.`, children: /* @__PURE__ */ jsxs3(Stack3, { gap: "xs", children: [
        (ticket?.hasSession || pr) && /* @__PURE__ */ jsxs3(Row3, { gap: "md", wrap: true, children: [
          ticket?.hasSession && /* @__PURE__ */ jsx3(LaneLink, { ticketId: ticket.id, place: "end" }),
          pr && /* @__PURE__ */ jsx3(Link3, { href: pr.url, children: `PR #${pr.number}` })
        ] }),
        /* @__PURE__ */ jsx3(Remove, { epic })
      ] }) });
    }
    case "stopped":
      return /* @__PURE__ */ jsx3(Callout2, { tone: "warning", icon: "warning", title: `#${n} stopped: ${merged} of ${total} merged. The orchestrator is no longer running.`, children: /* @__PURE__ */ jsx3(Remove, { epic }) });
    default:
      return null;
  }
}
function ReadError({ epics, now }) {
  const failing = epics.filter((e) => e.readError);
  if (!failing.length) return null;
  const source = failing[0].readError?.source === "orca" ? "Orca" : "GitHub";
  const reads = failing.map((e) => e.lastReadAt).filter((t) => t !== null).sort();
  const age = reads.length ? ` Showing data from ${ago(reads[0], now)} ago.` : "";
  return /* @__PURE__ */ jsx3(Callout2, { tone: "warning", icon: "warning", title: `Couldn't reach ${source}.${age}`, children: /* @__PURE__ */ jsx3(Button2, { size: "xs", variant: "outline", onPress: () => void tryAgain(), children: "Try again" }) });
}

// src/panel/start-epic.tsx
import { Button as Button3, Callout as Callout3, Card, Field, Link as Link4, Row as Row4, Select, Spinner as Spinner2, Stack as Stack4, Text as Text4, Textarea as Textarea2, read as read3, set as set3 } from "orca";

// src/panel/start-epic/state.ts
import { atom as atom4, plugin as plugin4, set as set2, update as update3 } from "orca";
var blank = { open: false, epicId: "", notes: "", phase: "idle", error: "" };
var formAtom = atom4("start-form", blank, { persist: "plugin" });
var listAtom = atom4(null);
var skillAtom = atom4(void 0);
var STARTING_MS = 12e4;
function loadList() {
  set2(listAtom, null);
  plugin4.request("epics.open", {}).then(
    (out) => {
      set2(listAtom, out);
      if ("running" in out) update3(formAtom, (f) => f.phase === "starting" && out.running.includes(f.epicId) ? blank : f);
    },
    (e) => set2(listAtom, { error: "failed", reason: e instanceof Error ? e.message : String(e) })
  );
}
function setupStartEpic(ctx) {
  update3(formAtom, (f) => f.phase === "starting" && f.since !== void 0 && Date.now() - f.since > STARTING_MS ? { ...f, phase: "idle" } : f);
  ctx.subscriptions.push(
    plugin4.on(
      "epics.changed",
      (model) => update3(formAtom, (f) => model.epics.some((e) => e.id === f.epicId && e.hasOrchestrator && e.end === "running") && (f.phase === "starting" || f.phase === "error") ? blank : f)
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
async function startEpic(f, epicId, onOpenChange) {
  if (inflight) return;
  if (!epicId) return void set2(formAtom, { ...f, phase: "nopick" });
  const since = lastSince = Math.max(Date.now(), lastSince + 1);
  inflight = since;
  set2(formAtom, { ...f, open: true, epicId, phase: "starting", error: "", since });
  const out = await plugin4.request("epic.start", f.notes.trim() ? { epicId, notes: f.notes.trim() } : { epicId }, { timeoutMs: STARTING_MS }).catch((e) => ({
    error: "launch_failed",
    reason: e instanceof Error ? e.message : String(e)
  }));
  update3(formAtom, (cur) => {
    if (cur.since !== since) return cur;
    if ("started" in out) return blank;
    return { ...f, open: true, epicId, phase: "error", error: out.error === "launch_failed" ? `The orchestrator session didn't open: ${out.reason}` : out.reason };
  });
  if (inflight !== since) return;
  inflight = 0;
  if ("started" in out) onOpenChange(false);
}

// src/panel/start-epic.tsx
import { jsx as jsx4, jsxs as jsxs4 } from "orca/jsx-runtime";
var GH_MISSING = "Install the GitHub CLI (gh) on this computer to run an epic.";
var hashes = (ids) => {
  const n = ids.map((id) => `#${numberOf(id)}`);
  return n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
};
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
        children: "Start epic"
      }
    );
  }
  if (!isOpen) return null;
  return /* @__PURE__ */ jsx4(Card, { title: "Start epic", children: /* @__PURE__ */ jsx4(Body, { f, onOpenChange }) });
}
function Body({ f, onOpenChange }) {
  const list = read3(listAtom);
  const skill = read3(skillAtom);
  const cancel = () => {
    resetStart();
    set3(formAtom, blank);
    onOpenChange(false);
  };
  const cancelButton = /* @__PURE__ */ jsx4(Button3, { variant: "outline", onPress: cancel, children: "Cancel" });
  if (list === null) return /* @__PURE__ */ jsxs4(Stack4, { gap: "sm", children: [
    /* @__PURE__ */ jsx4(Spinner2, { label: "Loading open epics from GitHub\u2026" }),
    cancelButton
  ] });
  if ("error" in list) {
    if (list.error === "not_found") return /* @__PURE__ */ jsxs4(Stack4, { gap: "sm", children: [
      /* @__PURE__ */ jsx4(Text4, { children: GH_MISSING }),
      cancelButton
    ] });
    return /* @__PURE__ */ jsx4(Callout3, { tone: "danger", icon: "error", title: "Couldn't load open epics", children: /* @__PURE__ */ jsxs4(Stack4, { gap: "sm", children: [
      /* @__PURE__ */ jsx4(Text4, { size: "xs", children: list.reason }),
      /* @__PURE__ */ jsxs4(Row4, { gap: "sm", children: [
        /* @__PURE__ */ jsx4(Button3, { onPress: loadList, children: "Try again" }),
        cancelButton
      ] })
    ] }) });
  }
  const running = list.running;
  const offered = list.epics.filter((e) => !running.includes(e.id));
  if (!offered.length)
    return /* @__PURE__ */ jsxs4(Stack4, { gap: "sm", children: [
      /* @__PURE__ */ jsx4(Text4, { children: list.repo ? `There are no open epics in ${list.repo}.` : "There are no open epics here." }),
      /* @__PURE__ */ jsxs4(Row4, { gap: "md", children: [
        cancelButton,
        list.repo && /* @__PURE__ */ jsx4(Link4, { href: `https://github.com/${list.repo}`, children: "Open GitHub" })
      ] })
    ] });
  const picked = offered.some((e) => e.id === f.epicId) ? f.epicId : offered.length === 1 ? offered[0].id : "";
  const starting = f.phase === "starting";
  const pickedEpic = offered.find((e) => e.id === picked);
  const helper = pickedEpic ? `${pickedEpic.ticketCount} ${pickedEpic.ticketCount === 1 ? "ticket" : "tickets"}` : running.length ? `${hashes(running)} ${running.length === 1 ? "is" : "are"} already running here.` : void 0;
  const edit = (patch) => set3(formAtom, { ...f, ...patch, phase: "idle" });
  const shownId = f.epicId || picked;
  return /* @__PURE__ */ jsxs4(Stack4, { gap: "md", children: [
    /* @__PURE__ */ jsx4(Field, { label: "Epic", description: f.phase === "nopick" ? void 0 : helper, error: f.phase === "nopick" ? "Pick an epic first" : void 0, children: /* @__PURE__ */ jsx4(
      Select,
      {
        label: "Epic",
        labelHidden: true,
        value: picked,
        placeholder: "Pick an epic",
        options: offered.map((e) => ({ value: e.id, label: `#${numberOf(e.id)} ${e.title}` })),
        disabled: starting,
        onChange: (epicId) => edit({ epicId })
      }
    ) }),
    /* @__PURE__ */ jsx4(Textarea2, { label: "Notes (optional)", placeholder: "Anything the orchestrator should know", rows: 3, value: f.notes, disabled: starting, onChange: (notes) => edit({ notes }) }),
    skill !== void 0 && /* @__PURE__ */ jsx4(Text4, { muted: true, size: "xs", children: skill ? `Skill: ${skill} (from settings)` : "Skill: none (set one in the plugin settings)" }),
    starting && /* @__PURE__ */ jsxs4(Stack4, { gap: "xs", children: [
      /* @__PURE__ */ jsx4(Spinner2, { label: `Starting epic #${numberOf(shownId)}\u2026` }),
      /* @__PURE__ */ jsx4(Text4, { muted: true, size: "xs", children: "Opening the orchestrator session" }),
      /* @__PURE__ */ jsx4(Button3, { variant: "outline", onPress: cancel, children: "Cancel" })
    ] }),
    f.phase === "error" && /* @__PURE__ */ jsx4(Callout3, { tone: "danger", icon: "error", title: `Couldn't start epic #${numberOf(shownId)}`, children: /* @__PURE__ */ jsxs4(Stack4, { gap: "sm", children: [
      /* @__PURE__ */ jsx4(Text4, { size: "xs", children: f.error }),
      /* @__PURE__ */ jsx4(Row4, { gap: "md", children: /* @__PURE__ */ jsx4(Button3, { onPress: () => edit({}), children: "Try again" }) })
    ] }) }),
    (f.phase === "idle" || f.phase === "nopick") && /* @__PURE__ */ jsxs4(Row4, { gap: "sm", wrap: true, children: [
      /* @__PURE__ */ jsx4(Button3, { variant: "solid", onPress: () => void startEpic(f, picked, onOpenChange), children: "Start epic" }),
      cancelButton
    ] })
  ] });
}

// src/panel/ticket-row.tsx
import { Badge, Box as Box2, Collapsible, KeyValue, Link as Link6, Row as Row5, Stack as Stack5, Text as Text6, read as read4, update as update4 } from "orca";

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
    items.length > 0 && /* @__PURE__ */ jsx6(Collapsible, { title: "Details", open: details, onChange: (o) => update4(openDetailsAtom, (m) => ({ ...m, [ticket.id]: o })), children: /* @__PURE__ */ jsx6(KeyValue, { label: `Ticket #${ticket.number}`, items }) })
  ] });
}
function TicketRow({ ticket, epic, open: open2, onOpenChange, now }) {
  const line = foldedLine(ticket, now);
  return /* @__PURE__ */ jsxs6(Row5, { gap: "sm", align: "start", wrap: true, children: [
    /* @__PURE__ */ jsx6(Box2, { grow: true, width: TITLE_BASIS, minWidth: TITLE_MIN_WIDTH, children: /* @__PURE__ */ jsx6(Collapsible, { title: `#${ticket.number} ${ticket.title}`, description: open2 && hiddenWhenOpen(ticket, line) ? void 0 : line ?? void 0, open: open2, onChange: onOpenChange, children: /* @__PURE__ */ jsx6(Detail, { ticket, epic, now }) }) }),
    /* @__PURE__ */ jsx6(Box2, { paddingY: "sm", children: /* @__PURE__ */ jsx6(Badge, { tone: stateTone(ticket.state), children: ticket.state }) })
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
  const state = new Map(model.epics.flatMap((e) => e.tickets.map((t) => [t.id, t.state])));
  const events = model.activity.filter((e) => !isRunEvent(e)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, ACTIVITY_MAX);
  return /* @__PURE__ */ jsx7(List, { children: events.map((ev, i) => /* @__PURE__ */ jsx7(ListItem, { title: eventLine(ev), children: /* @__PURE__ */ jsxs7(Row6, { gap: "xs", align: "center", children: [
    /* @__PURE__ */ jsx7(RelativeTime2, { at: Date.parse(ev.at), muted: true }),
    /* @__PURE__ */ jsx7(Text7, { muted: true, size: "xs", children: "\xB7" }),
    /* @__PURE__ */ jsx7(Link7, { href: model.epics.find((e) => e.id === ev.epicId)?.url, children: `#${numberOf(ev.epicId)}` }),
    ev.type === "Needs you" && ev.ticketId && state.get(ev.ticketId) === "Needs you" && /* @__PURE__ */ jsx7(Badge2, { tone: "warning", children: "Needs you" })
  ] }) }, `${ev.at}-${ev.type}-${ev.ticketId ?? ev.epicId}-${i}`)) });
}

// src/panel/lanes-tab.tsx
import { Badge as Badge3, Box as Box3, Collapsible as Collapsible2, KeyValue as KeyValue2, Link as Link8, Row as Row7, Stack as Stack6, Text as Text8, read as read5, update as update5 } from "orca";
import { jsx as jsx8, jsxs as jsxs8 } from "orca/jsx-runtime";
function LaneFacts({ ticket, now }) {
  const line = laneLine(ticket, now);
  const pr = ticket.prs.find((p) => p.state === "Open" || p.state === "Draft");
  if (!line && !pr) return null;
  return /* @__PURE__ */ jsxs8(Row7, { gap: "sm", align: "center", wrap: true, children: [
    line && /* @__PURE__ */ jsx8(Text8, { size: "xs", muted: !line.tone, tone: line.tone, children: line.text }),
    pr && /* @__PURE__ */ jsx8(PrParts, { pr, checksOnly: true })
  ] });
}
function LaneRow({ ticket, now }) {
  const open2 = read5(openLanesAtom)[ticket.id] ?? false;
  const profile = profileLine(ticket.profile);
  return /* @__PURE__ */ jsxs8(Stack6, { gap: "xs", children: [
    /* @__PURE__ */ jsxs8(Row7, { gap: "sm", align: "start", wrap: true, children: [
      /* @__PURE__ */ jsx8(Box3, { grow: true, width: "0%", minWidth: 180, children: /* @__PURE__ */ jsx8(Collapsible2, { title: `#${ticket.number} ${ticket.title}`, open: open2, onChange: (o) => update5(openLanesAtom, (m) => ({ ...m, [ticket.id]: o })), children: /* @__PURE__ */ jsxs8(Stack6, { gap: "sm", children: [
        /* @__PURE__ */ jsx8(LaneFacts, { ticket, now }),
        profile && /* @__PURE__ */ jsx8(KeyValue2, { items: [{ label: "Profile", value: profile }] }),
        ticket.hasSession && /* @__PURE__ */ jsx8(LaneLink, { ticketId: ticket.id, place: "lanes" })
      ] }) }) }),
      /* @__PURE__ */ jsx8(Box3, { paddingY: "sm", children: /* @__PURE__ */ jsx8(Badge3, { tone: stateTone(ticket.state), children: ticket.state }) })
    ] }),
    !open2 && /* @__PURE__ */ jsx8(LaneFacts, { ticket, now })
  ] });
}
var groupLine = (e) => `#${numberOf(e.id)} \xB7 ${e.counts.merged} of ${e.counts.total} merged`;
function LanesTab({ epics, lanes, now }) {
  return /* @__PURE__ */ jsxs8(Stack6, { gap: "md", children: [
    /* @__PURE__ */ jsx8(Text8, { muted: true, size: "xs", children: lanesInUse(lanes) }),
    epics.map((epic) => {
      const { cards, queued } = lanesOf(epic);
      return /* @__PURE__ */ jsxs8(Stack6, { gap: "sm", children: [
        /* @__PURE__ */ jsx8(Text8, { muted: true, size: "xs", children: groupLine(epic) }),
        cards.map((t) => /* @__PURE__ */ jsx8(LaneRow, { ticket: t, now }, t.id)),
        queued.map((t) => /* @__PURE__ */ jsxs8(Row7, { gap: "sm", align: "center", wrap: true, children: [
          /* @__PURE__ */ jsx8(Badge3, { tone: "neutral", children: "Queued" }),
          /* @__PURE__ */ jsxs8(Text8, { size: "xs", muted: true, children: [
            /* @__PURE__ */ jsx8(Link8, { href: t.url, children: `#${t.number}` }),
            " starts when a lane is free"
          ] })
        ] }, t.id))
      ] }, epic.id);
    })
  ] });
}

// src/panel/shell.tsx
import { Fragment as Fragment2, jsx as jsx9, jsxs as jsxs9 } from "orca/jsx-runtime";
var isFirstLoad = (e) => e.lastReadAt === null && e.tickets.length === 0;
var mergedLine = (e) => `${e.counts.merged} of ${e.counts.total} merged`;
var lanesLine = (e) => `${e.counts.activeLanes} of ${e.counts.cap} lanes active`;
var percent = (e) => e.counts.total ? Math.round(100 * e.counts.merged / e.counts.total) : 0;
var loading = (e) => /* @__PURE__ */ jsx9(Spinner3, { label: `Loading #${numberOf(e.id)} from GitHub\u2026` });
function goTo(epic, ticket) {
  set4(tabAtom, "tickets");
  update6(openEpicsAtom, (m) => ({ ...m, [epic.id]: true }));
  update6(openTicketsAtom, (m) => ({ ...m, [ticket.id]: true }));
}
function GoTo({ epic, ticket, button, label }) {
  return button ? /* @__PURE__ */ jsx9(Button4, { size: "xs", variant: "outline", onPress: () => goTo(epic, ticket), children: label }) : /* @__PURE__ */ jsx9(Row8, { children: /* @__PURE__ */ jsx9(Link9, { onPress: () => goTo(epic, ticket), children: label }) });
}
function Alerts({ epics, now }) {
  const many = epics.length > 1;
  const { asks, failed } = callouts(epics);
  const where = (e) => many ? ` \xB7 in #${numberOf(e.id)}` : "";
  return /* @__PURE__ */ jsxs9(Stack7, { gap: "sm", children: [
    asks.map(({ epic, ticket }) => /* @__PURE__ */ jsx9(Callout4, { tone: "warning", icon: "warning", title: many ? `#${ticket.number} ${ticket.title}${where(epic)}` : `#${ticket.number} needs you`, children: /* @__PURE__ */ jsxs9(Stack7, { gap: "xs", children: [
      many && /* @__PURE__ */ jsx9(Text9, { muted: true, size: "xs", children: askedLine(ticket, now) ?? "" }),
      many && /* @__PURE__ */ jsx9(Text9, { size: "xs", children: clamp(ticket.question?.text ?? "") }),
      /* @__PURE__ */ jsx9(GoTo, { epic, ticket, button: many, label: "Reply" })
    ] }) }, ticket.id)),
    failed.map(({ epic, ticket }) => /* @__PURE__ */ jsx9(Callout4, { tone: "danger", icon: "error", title: `#${ticket.number} failed${where(epic)}`, children: /* @__PURE__ */ jsx9(GoTo, { epic, ticket, button: false, label: "See why" }) }, ticket.id))
  ] });
}
function Tickets({ epic, now }) {
  const openTickets = read6(openTicketsAtom);
  return /* @__PURE__ */ jsx9(Stack7, { gap: "sm", children: [...epic.tickets].sort((a, b) => a.number - b.number).map((t) => /* @__PURE__ */ jsx9(TicketRow, { ticket: t, epic, now, open: openTickets[t.id] ?? false, onOpenChange: (o) => update6(openTicketsAtom, (m) => ({ ...m, [t.id]: o })) }, t.id)) });
}
function Group({ epic, index, now }) {
  const open2 = read6(openEpicsAtom)[epic.id] ?? index === 0;
  return /* @__PURE__ */ jsx9(Collapsible3, { title: foldedTitle(epic), description: epic.end === "running" ? `${mergedLine(epic)} \xB7 ${lanesLine(epic)}` : mergedLine(epic), open: open2, onChange: (o) => update6(openEpicsAtom, (m) => ({ ...m, [epic.id]: o })), children: isFirstLoad(epic) ? loading(epic) : /* @__PURE__ */ jsxs9(Stack7, { gap: "sm", children: [
    /* @__PURE__ */ jsx9(EpicEnd, { epic }),
    /* @__PURE__ */ jsx9(Progress, { label: mergedLine(epic), value: percent(epic) }),
    /* @__PURE__ */ jsx9(Tickets, { epic, now })
  ] }) });
}
function TicketsTab({ epics, now }) {
  if (epics.length === 1) return /* @__PURE__ */ jsx9(Tickets, { epic: epics[0], now });
  return /* @__PURE__ */ jsx9(Stack7, { gap: "sm", children: epics.map((e, i) => /* @__PURE__ */ jsx9(Group, { epic: e, index: i, now }, e.id)) });
}
function useStart(epics) {
  return { runningEpicIds: epics.map((e) => e.id), open: read6(startOpenAtom), onOpenChange: (o) => set4(startOpenAtom, o) };
}
function Badges({ epics }) {
  const sum = totals(epics);
  const folded = foldedAsks(epics, read6(openTicketsAtom), read6(openEpicsAtom)) > 0;
  return /* @__PURE__ */ jsxs9(Fragment2, { children: [
    folded && /* @__PURE__ */ jsx9(Badge4, { tone: "warning", children: `${sum.needsYou} needs you` }),
    sum.failed > 0 && /* @__PURE__ */ jsx9(Badge4, { tone: "danger", children: `${sum.failed} failed` })
  ] });
}
function Header({ epics }) {
  const start = useStart(epics);
  const [one] = epics;
  if (epics.length > 1) {
    return /* @__PURE__ */ jsxs9(Stack7, { gap: "sm", children: [
      /* @__PURE__ */ jsxs9(Row8, { gap: "sm", align: "center", wrap: true, children: [
        /* @__PURE__ */ jsx9(Heading, { level: 3, children: `${epics.length} epics` }),
        /* @__PURE__ */ jsx9(Badges, { epics })
      ] }),
      /* @__PURE__ */ jsx9(StartEpic, { ...start, placement: "button" })
    ] });
  }
  return /* @__PURE__ */ jsxs9(Stack7, { gap: "sm", children: [
    /* @__PURE__ */ jsx9(Heading, { level: 3, children: epicTitle(one) }),
    /* @__PURE__ */ jsx9(Row8, { children: /* @__PURE__ */ jsx9(Link9, { href: one.url, children: `#${numberOf(one.id)} on GitHub` }) }),
    !isFirstLoad(one) && /* @__PURE__ */ jsx9(Progress, { label: mergedLine(one), value: percent(one) }),
    !isFirstLoad(one) && /* @__PURE__ */ jsxs9(Row8, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx9(Badges, { epics }),
      /* @__PURE__ */ jsx9(Text9, { muted: true, size: "xs", children: lanesLine(one) }),
      /* @__PURE__ */ jsx9(StartEpic, { ...start, placement: "button" })
    ] })
  ] });
}
function Empty({ start }) {
  return /* @__PURE__ */ jsxs9(Stack7, { gap: "md", children: [
    /* @__PURE__ */ jsxs9(Row8, { gap: "sm", align: "center", wrap: true, children: [
      /* @__PURE__ */ jsx9(Heading, { level: 3, children: "Activity" }),
      !start.open && !read6(formAtom).open && /* @__PURE__ */ jsx9(StartEpic, { ...start, placement: "button" })
    ] }),
    /* @__PURE__ */ jsx9(StartEpic, { ...start, placement: "form" }),
    /* @__PURE__ */ jsx9(Text9, { muted: true, children: "No activity yet. Start an epic to see its tickets here." })
  ] });
}
function Shell() {
  const model = read6(modelAtom);
  const tab = read6(tabAtom);
  const start = useStart(model?.epics ?? []);
  const now = Date.now();
  if (!model) return /* @__PURE__ */ jsx9(Spinner3, { label: "Loading", labelHidden: true });
  if (model.epics.length === 0) return /* @__PURE__ */ jsx9(Empty, { start });
  const epics = finishedLast([...model.epics].sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? "")));
  if (epics.length === 1 && isFirstLoad(epics[0])) {
    return /* @__PURE__ */ jsxs9(Stack7, { gap: "md", children: [
      /* @__PURE__ */ jsx9(Header, { epics }),
      loading(epics[0])
    ] });
  }
  return /* @__PURE__ */ jsxs9(Stack7, { gap: "md", children: [
    /* @__PURE__ */ jsx9(Header, { epics }),
    /* @__PURE__ */ jsx9(ReadError, { epics, now }),
    epics.length === 1 && /* @__PURE__ */ jsx9(EpicEnd, { epic: epics[0] }),
    /* @__PURE__ */ jsx9(StartEpic, { ...start, placement: "form" }),
    /* @__PURE__ */ jsxs9(Tabs, { label: "Panel", value: tab, onChange: (v) => set4(tabAtom, v), children: [
      /* @__PURE__ */ jsx9(Tab, { value: "tickets", label: "Tickets" }),
      /* @__PURE__ */ jsx9(Tab, { value: "lanes", label: "Lanes" }),
      /* @__PURE__ */ jsx9(Tab, { value: "activity", label: "Activity" })
    ] }),
    tab === "tickets" && /* @__PURE__ */ jsxs9(Stack7, { gap: "md", children: [
      /* @__PURE__ */ jsx9(Alerts, { epics, now }),
      /* @__PURE__ */ jsx9(TicketsTab, { epics, now })
    ] }),
    tab === "lanes" && /* @__PURE__ */ jsx9(LanesTab, { epics, lanes: model.lanes, now }),
    tab === "activity" && /* @__PURE__ */ jsx9(ActivityTab, { model })
  ] });
}

// src/panel.tsx
import { jsx as jsx10 } from "orca/jsx-runtime";
function setup(ctx) {
  setupStartEpic(ctx);
  ctx.subscriptions.push(plugin5.on("epics.changed", (model) => {
    set5(modelAtom, model);
    pruneReplies(model);
  }));
  plugin5.request("epics.get", {}).then(
    (model) => {
      if (!ctx.signal.aborted) {
        set5(modelAtom, model);
        pruneReplies(model);
      }
    },
    // shortcut: a failed first read shows no epics; the read-error states are #17's.
    () => ctx.signal.aborted || set5(modelAtom, { epics: [], runs: [], lanes: { inUse: 0, cap: 3 }, activity: [] })
  );
}
function Panel() {
  return /* @__PURE__ */ jsx10(Shell, {});
}
export {
  Panel as default,
  setup
};
