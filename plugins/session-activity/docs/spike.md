# Spike #18: can the worker run gh and orca, and where does the lane profile live

Every answer carries one of two labels:

- **ran here**: run on the Linux dev box against the headless Orca CLI 1.4.291, on 2026-12-06.
- **read from source**: taken from the Orca plugin docs and typings.
  - `ref-host-api`, `ref-events`, `ref-manifest` and `ref-recipes` with a line number are the plugin-authoring references in the design folder (`design/orca-session-activity/facts/`). They were printed by `orca skills get orca-plugin-authoring --reference` on CLI 1.4.291, from Orca's [plugin-authoring guide](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md), so the method or field name is the stable cite and the line number is only where it sits in that copy.
  - `resources/plugins/types/orca-worker.d.ts` is the typings file shipped with the 1.4.214 resources.

The references come from CLI 1.4.291; only the typings file is from the 1.4.214 resources. Nothing run here contradicted either.

Orca on this box is headless. `orca plugin list --json` answers "Plugin service is not available on this runtime", and `orca plugin shot` and `orca plugin dev load` fail. So no plugin worker ran inside the desktop app. What did run is the same worker code under `orca plugin test` through `mountWorker`.

The recorded JSON is in [`../test/fixtures/`](../test/fixtures/) and listed [below](#fixtures). The probe plugin is in [`spike/probe-plugin/`](../../../spike/probe-plugin/).

## Decision for T09 and #20

1. **The worker runs `gh` and `orca` as child processes** with `execFile`, and parses their `--json` stdout. It does not use a hidden terminal.
   - When a call fails with `error.code === 'ENOENT'`, the worker retries by absolute path:
     - `orca`: `~/.orca/cli/bin/orca`. This retry ran here, under a bare `PATH`.
     - `gh`: `/opt/homebrew/bin/gh`, then `/usr/local/bin/gh`. Neither path exists on this box, so these are not confirmed.
   - If every path fails, the panel shows "CLI not found" with the paths it tried.
2. **The lane profile is read from Orca's dispatch record, not from a note line.**
   - Read agent, model and effort from one `orchestration worker-show --dispatch <id> --json --full` per dispatch, at `result.worker.startOptions.launch.effective.{agent,model,effort}`.
   - Cache it by dispatch id, because a dispatch's profile never changes. The field survives a stop. The note does not.
   - For live workers, agent and model are also in `worker-list --full` at `projection.provider.{id,model}`. Do not split the `agent: "claude/claude-haiku-4-5"` string from the plain `worker-list`.

Both decisions have a fallback, and its cost is named below. Neither fallback is chosen. #20 is commented anyway, because decision 2 changes its read list.

## Question 1: can the worker run gh and orca as child processes?

### Answer: yes, here (ran here)

`spike/probe-plugin` is a `trusted-worker` plugin.

- Its request handler `cli.probe` runs five commands through `execFile` (`src/cli.ts`):
  - `gh api repos/<owner>/orca-plugins/issues/11/sub_issues`
  - `orca orchestration task-list`, `worker-list` and `gate-list`, each with `--run <id> --json`
  - `orca agent list --json`
- It then runs the absolute-path retries as `fallbacks`: `~/.orca/cli/bin/orca agent list --json`, `/opt/homebrew/bin/gh api rate_limit` and `/usr/local/bin/gh api rate_limit`.
- It returns each command's time, exit status, error `code`, byte count and top-level keys, plus `process.env.PATH`, `process.versions.node` and `process.versions.electron`.

```
$ cd spike/probe-plugin && SPIKE_RUN=<run> orca plugin test . --json
✔ cli.probe: execFile runs gh and orca and their stdout parses as JSON
✔ runJson: a missing binary resolves ok:false with code ENOENT
… (trimmed: the panel test and the second runJson test also pass)
ℹ tests 4  pass 4  fail 0
{"ok":true,"result":{"runner":"node","code":0,"node":"system",...}}
```

Trimmed probe output, with the five commands running in parallel:

| command | ms | ok |
|---|---|---|
| `gh api …/issues/11/sub_issues` | 895 | true |
| `orca orchestration task-list --run … --json` | 446 | true |
| `orca orchestration worker-list --run … --json` | 629 | true |
| `orca orchestration gate-list --run … --json` | 496 | true |
| `orca agent list --json` | 622 | true |
| fallback: `~/.orca/cli/bin/orca agent list --json` | 268 | true |

Run one at a time from plain Node, with `node spike/cli-probe.mjs <outDir> <runId> <dispatchId>`, the timings were:

| command | ms |
|---|---|
| gh | 738 |
| task-list | 213 |
| worker-list | 167 |
| worker-list `--full` | 137 |
| gate-list | 170 |
| agent list | 179 |
| worker-show `--full` | 146 |

The runtime and grants (ran here):

- `process.versions.electron` is null.
- `orca plugin test` runs the worker on the first `node` it finds on `PATH`.
  - With the shell's `PATH`, that is the system Node 24.16.0 (`"node":"system"`).
  - Under `env -i HOME=$HOME PATH=/usr/bin:/bin ~/.orca/cli/bin/orca plugin test .`, it is Orca's own Node 24.22.3 (`"node":"orca"`).
- Nothing gated `child_process` under `orca plugin test`.
- `orca plugin check` passes and lists only the install-time grant (`needsApproval: true`), with `execution: trusted-worker` and the capabilities `storage:own`, `agent:read`, `workspace:read`, `terminal:send`, `terminal:read` and `agent:launch`.
  - The grant wording is "Runs its own code in a separate Node.js process on the Orca host, with your user account's access to that machine."

The test runner inherits the shell's environment (ran here):

- Under `orca plugin test`, the worker saw the calling terminal's `PATH` and `ORCA_TERMINAL_HANDLE`. So these `orca` calls ran bound to that terminal, as a lane would.
- The desktop worker will not have a calling terminal. Unbound behaviour is covered under [#20 item 2](#2-how-the-worker-finds-orchestrator-and-lane-sessions).

### What a missing PATH looks like (ran here)

```
$ env -i HOME=$HOME PATH=/usr/bin:/bin ~/.orca/cli/bin/orca plugin test .
gh api …/sub_issues                              594 ms  ok
orca orchestration task-list --json                8 ms  error "spawn orca ENOENT"  code "ENOENT"
orca orchestration worker-list --json              7 ms  error "spawn orca ENOENT"  code "ENOENT"
orca orchestration gate-list --json                5 ms  error "spawn orca ENOENT"  code "ENOENT"
orca agent list --json                             3 ms  error "spawn orca ENOENT"  code "ENOENT"
fallback ~/.orca/cli/bin/orca agent list --json  171 ms  ok
fallback /opt/homebrew/bin/gh api rate_limit       4 ms  error "spawn /opt/homebrew/bin/gh ENOENT"  code "ENOENT"
fallback /usr/local/bin/gh api rate_limit          2 ms  error "spawn /usr/local/bin/gh ENOENT"  code "ENOENT"
```

- `gh` lives at `/usr/bin/gh` here. `orca` lives at `~/.orca/cli/bin/orca`, which the login shell adds to `PATH`.
- The failure is fast and carries `code: "ENOENT"`. The absolute-path `orca` call then succeeds. That is the retry in the decision.
- The cli.probe test fails in this mode, as it should, because it asserts that the bare `orca` calls succeed.

### The desktop app worker (read from source, not confirmed)

- `ref-manifest:26`: `main` is a "Node entry run in an out-of-process plugin worker".
- `ref-recipes:96`: "Workers run on the desktop machine."
- `resources/plugins/types/orca-worker.d.ts:3`: the typings mirror `src/main/plugins/workers/plugin-host-runtime.ts`. The host checks host-API calls against the granted capabilities. Nothing in the typings or docs restricts Node built-ins, and the docs name no consent beyond the install grant.

Four things this box cannot show:

1. **PATH.** An app started from the macOS Dock or Finder gets launchd's `PATH` (`/usr/bin:/bin:/usr/sbin:/sbin`), unless Orca rebuilds it from the login shell. Without that rebuild, `orca` and Homebrew's `gh` fail with `ENOENT`, as above. Whether Orca's worker inherits a rebuilt `PATH` is not in the plugin references.
2. **The macOS CLI location.** That the Mac CLI also lives at `~/.orca/cli/bin/orca` is not confirmed.
3. **Prompts.** Whether the desktop app asks for anything beyond the install grant when a worker spawns a process.
4. **Electron.** Whether `execFile` behaves the same inside the Electron-hosted worker process (`process.versions.electron` set) as under plain Node.

### Desktop steps that would confirm it (Mac)

1. Copy `spike/probe-plugin` to the Mac and run `orca plugin install <folder>`. It stops with `approval_required` and prints the grant and a fingerprint. Re-run it with `--approve <fingerprint>`, and record the grant wording.
2. Quit Orca and start it from the Dock, not from a terminal, so the app gets the GUI `PATH`.
3. Open the "Spike 18 probe" panel and press **Run probe**. The panel sends no run id, so the orchestration calls run unscoped. That is enough to test spawning.
4. Record:
   - `path`
   - `node` and `electron`
   - each command's `ok`, `ms`, `error` and `code`
   - whether any prompt appeared, and its wording
5. Read the `fallbacks` lines, which run every absolute path the decision names:
   - `~/.orca/cli/bin/orca agent list --json`: if this fails, run `ls ~/.orca/cli/bin` and `which orca` in Terminal, and record where the Mac CLI lives.
   - `/opt/homebrew/bin/gh` and `/usr/local/bin/gh`: one of them should succeed when `gh` is installed with Homebrew.
6. Check last activity for Stuck. Leave a lane agent idle at a prompt for 30 minutes without touching its terminal, then compare:
   - `orca terminal list --json` → that terminal's `lastOutputAt`: does it stay put, or does a repaint move it?
   - `agent.listSessions` → that session's `updatedAt`: does it track the agent's last message? The probe does not call it. This needs a worker that declares `history:read` (since 1.4.259, so `engines.orca >=1.4.259`).
7. Uninstall with `orca plugin uninstall <plugin key>`. Here `orca plugin check` reports the key as `local.spike18-probe`; take the key from `orca plugin list` on the Mac.

### Fallback: a hidden terminal (ran here, as a CLI stand-in)

`terminal.create` and `terminal.read` are host-API calls, which only a real worker can make. So the fallback was timed with the CLI calls that back them:

1. `orca terminal create` makes the terminal.
2. `orca terminal send --text '<cmd>' --enter` runs the command. The timed command was `orca orchestration worker-list --run … --json | tr -d '\n'; echo; echo SPIKE18_END<n>`.
3. `orca terminal read --cursor <n> --json` is polled until a line equal to `SPIKE18_END<n>` appears. The echoed command line also contains the sentinel, so a substring match would stop too early.

What it costs:

| cost | measured |
|---|---|
| Speed | Three round trips for `worker-list` took 1786, 1084 and 998 ms, two reads each. The timings were read off the console; the reads are not kept as fixtures. `execFile` ran plain `worker-list` in 167–629 ms, so the fallback is about 1.6 to 11 times slower. |
| Data loss | `gh api …/sub_issues \| jq -c .; echo SPIKE18_BIG` printed the 169 KB issue list on one line. The read returned only that line's last 4333 characters (4331 after scrubbing), with `truncated: false`: a silent loss (`orca-terminal-read-truncated.json`). Pretty-printed JSON lost its indentation. The fallback needs one compact record per line (`--jq '.[] \| @json'`, or `jq -c '.[]'`) and a sentinel line. |
| Grants | `terminal:send` and `terminal:read`, whose grant text is "type and run commands in your terminals" and "Read the output of your terminals". |
| Visibility | The send result warns "input was accepted, but this provider cannot report delivery". A terminal the plugin opens is a real terminal in a workspace, so it is not truly hidden. |

The read result's shape is in `orca-terminal-read.json`, recorded in an earlier, untimed round (`gate-list … echo SPIKE18_DONE`): `result.terminal.{tail[], nextCursor, latestCursor, truncated, limited, returnedLineCount}`. The send result is in `orca-terminal-send.json`.

## Question 2: where does the lane profile live?

### Answer: in Orca's dispatch record (ran here)

The test worker was a real `claude` lane, started with `orca orchestration worker-start --agent claude --model claude-haiku-4-5 --effort low`.

`worker-list --json`, while the worker runs:

```json
{"dispatchId":"ctx_…","taskId":"task_…","state":"ready","outcome":"in_progress","liveness":"live","agent":"claude/claude-haiku-4-5","terminal":"term_…",…}
```

- It gives agent and model as one string, but no effort.
- `worker-list --full` adds `projection.provider: {id: "claude", model: "claude-haiku-4-5"}` (`orca-worker-list-full.json`).
- After a stop, the `agent` field is gone (`orca-worker-list-stopped.json`).

`worker-show --dispatch ctx_… --json --full`:

```json
"startOptions":{"launch":{
  "requested":{"agent":"claude","model":"claude-haiku-4-5","effort":"low"},
  "effective":{"agent":"claude","model":"claude-haiku-4-5","effort":"low"}}}
```

- This is under `result.worker`, in `orca-worker-show-full.json`.
- It is unchanged after the stop (`orca-worker-show-stopped.json`).

### Why not the note line (ran here)

```
$ orca orchestration task-update --task task_… --note "profile: claude · claude-haiku-4-5 · low" --json
```

- The note is readable only with `worker-show --full`, at `result.dispatch.progressNote` (`orca-worker-show-full-with-note.json`).
- It is not in `worker-list` or `task-list`, `--full` or not. `orca-task-list-full.json` and `orca-worker-list-full.json` were both captured after the note was written. The only `profile:` text in them is inside the task's `spec`, which the orchestrator wrote at task creation, not the note.
- After the worker stops, `progressNote` is `null`.
- So the note line costs the same `worker-show` call as `startOptions.launch`, gives less, and is lost on stop.

**Fallback**, if a later Orca drops `startOptions.launch`:

- The orchestrator writes `profile: <agent> · <model> · <effort>` with `task-update --note` at dispatch.
- The worker parses it from `worker-show --full` → `result.dispatch.progressNote`.
- Cost: one note write per dispatch in the orchestrator, and no profile for stopped lanes.

## Answers for #20

### 1. How a lane question reaches the worker, and how a reply goes back (ran here)

The scratch lane never got past its first Bash permission prompt. So the operator ran `ask` and `task-update` on its behalf, with `--from <worker term_ handle>`. A bound lane calling `ask` without `--from` was not observed.

The question:

```
$ orca orchestration ask --question "…" --options "yes,no" --from <worker term_ handle> --json
{"ok":true,"result":{"messageId":"msg_…","pending":true,"next":"End your turn; Orca wakes you with the answer."}}
```

The worker reads the run's inbox:

```
$ orca orchestration inbox --run run_… --full --json
```

- It gets `result.messages[]` with `{id, run_id, from_handle: "dispatch:ctx_…", to_handle: "run:run_…", subject: "Question", type: "question", body, thread_id, payload, read, created_at, delivered_at}`, plus `count`.
- `payload` is a JSON string: `{taskId, dispatchId, question, options}`.
- Worker permission prompts arrive in the same inbox with `type: "escalation"` ("Worker is waiting for permission").
  - The body carries the approval id and the deny hint `orchestration deny --dispatch ctx_… --prompt apr_… --reason '<what to do instead>'`.
  - `allowedActions` is `["allow","deny"]` while the prompt is open, and `[]` once it is answered.
- Fixture: `orca-inbox.json`. The escalation bodies are kept whole in it.

The worker replies:

```
$ orca orchestration reply --id msg_… --body "yes" --from <coordinator_handle> --json
{"ok":true,"result":{"messageId":"msg_…","next":"…"}}
```

- `--from` is required. Without it, an unbound caller gets `consumer_fenced`: "This caller is not bound to Run …" (`orca-reply-no-from.json`).
  - The coordinator handle is `runs[].coordinator_handle` in `orchestration run-list --full --json` (`orca-run-list-full.json`).
  - It can be `null`: the `run_legacy_local` run in that fixture has none. A run with no coordinator handle cannot be replied to this way, and the panel should say so.
  - Setting `ORCA_TERMINAL_HANDLE=<coordinator_handle>` in the child's environment is the other way to bind. It worked for `worker-stop`, which has no `--from`, and was not tried for `reply`.
- The reply lands in `inbox --terminal dispatch:ctx_…` as `type: "status"`, `subject: "Re: Question"`, with `thread_id` set to the question's id (`orca-inbox-dispatch-after-reply.json`).
- **Not observed:** the lane waking on the reply. Its `delivered_at` stayed `null` while the scratch worker sat at a permission prompt.

The worker's attention signal (ran here):

- `worker-list` showed `attention: ["input"]` only after the `ask` (`orca-worker-list-asking.json`).
- The permission prompt alone did not set it. `attention` was absent and `projection.attention.categories` was `[]` while the worker sat at the prompt (`orca-worker-list-full.json`).
- So the escalation message in the inbox is the only signal for a permission prompt.

### 2. How the worker finds orchestrator and lane sessions

The CLI links them by pane (ran here):

- `orca terminal list --json` → `result.terminals[]` with `{handle: "term_…", ptyId, worktreeId, worktreePath, branch, tabId, leafId, title, connected, writable, lastOutputAt, preview, executionHostId, agentIdentity}` (`orca-terminal-list.json`).
- `orca agent list --json` → `result.agents[]` with `{orcaSessionId, kind, agent, state, worktreeId, workspace, repo, hostId, paneKey: "<tabId>:<leafId>", title, lastAssistantMessage, updatedAt}` (`orca-agent-list.json`).
- An agent's `paneKey` equals its terminal's `tabId:leafId`. A worker's `terminal` field in `worker-list` is the same `term_…` handle.
- The orchestrator is the run's `coordinator_handle`, also a `term_…` handle, when it is not `null`.
- An unbound caller (`env -u ORCA_TERMINAL_HANDLE`) with no `--run` gets every run's workers, with `scope: {source: "all"}` (`orca-worker-list-unbound.json`).
- The CLI analog of `terminal.focus` is `orca terminal switch`. There is no `orca agent resume`.

The host API (read from source):

- `terminal.focus({terminalId})` needs `workspace:write`, host API 1.7, and works in the desktop app only (`ref-host-api:138`).
- `agent.resume({workspaceId, agent, sessionId})` needs `agent:launch`, host API 1.8 (`ref-host-api:144`).
- `agent.status.changed` carries the `sessionId` that `agent.resume` takes (`ref-events:13`).

**Not confirmed:**

- that the host API's `terminalId` is the CLI's `term_…` handle
- that `agent.resume`'s `sessionId` is `agent list`'s `orcaSessionId`, rather than the agent's own session id

A desktop run of the probe that logs `agents.list()` next to `orca terminal list` would settle both.

### 3. What `agents.list` and `agent.status.changed` give, and last activity

The host API (read from source):

- `agents.list({workspaceId?})` needs `agent:read` (`ref-host-api:106`).
  - It gives `{terminalId, title, agent, state: "working"|"blocked"|"waiting"|"done", stateStartedAt, sessionId?, task?: {title}}[]`.
  - It covers the focused workspace, or the one `workspaceId` names. Seeing every lane means calling `workspace.list` (`workspace:read`) and then `agents.list` per workspace.
- `agent.status.changed` needs `agent:read` (`ref-events:13`).
  - It gives `{workspaceId, workspaceListId?, paneKey, terminalId?, title?, state, receivedAt, mainAgent?: {state, outcome?, stateStartedAt}, sessionId?}`.
- Neither `agents.list` nor `agent.status.changed` has a per-agent last-activity field.
  - `stateStartedAt` is when the agent entered its current state, not when it last did anything.
  - The only activity time is per workspace: `workspace.list({includeStatus: true})` → `status.lastActivityAt` (`ref-host-api:117`).
  - `agent.listSessions` (`history:read`, host API 1.9, `ref-host-api:154`) gives each session an `updatedAt`. What moves it is not documented, and it was not run here.

Last activity for Stuck, 30 minutes idle (ran here, not settled):

- The candidate is `lastOutputAt` (ms) from `orca terminal list --json`, matched to the lane by its `term_…` handle (`orca-terminal-list.json`).
- It is unproven for Stuck. The scratch worker sat `waiting` at its permission prompt from 01:36:04, and four reads of `terminal list` between 01:36:17 and 01:41:05 each found its `lastOutputAt` within 1 s of the read time. An idle shell terminal in the same reads stayed at 01:35:42. The window also held a note (01:37:02) and an ask/reply round trip (01:38:25–47), so the cause is not isolated. If a TUI repaint moves it, a stuck agent would never look idle.
- A 30-minute idle capture would settle it, together with `agent.listSessions` `updatedAt` (step 6 of the Mac steps).
- `orca agent list`'s `updatedAt` is a state-entry time, not activity. In the fixtures it equals the `since` of the worker's wait state (`orca-agent-list.json` and `orca-worker-show-full.json`).

## Not possible here

- Running the plugin inside the desktop app, screenshots, and `orca plugin dev load`/`shot`: the runtime is headless. The Mac steps are listed above.
- Recording a gate's shape: `gate-create` needs a bound run and answered `run_required`. That held with `--from` and with `ORCA_TERMINAL_HANDLE` set to the coordinator handle, because the coordinator terminal had already been closed. `orca-gate-list.json` holds only the empty list.
- A `gh-sub-issues` example with a populated assignee: none of the sub-issues had one when they were recorded.
- Removing what the spike created:
  - The CLI has no command to delete an orchestration run, so `run_a270521eb439` ("spike18 scratch run (delete me)") remains.
  - There is no `repo rm`, only `repo hide`, so the scratch repo record is hidden but not deleted.
  - The worker is stopped, its task is marked failed ("cancelled: spike18 scratch"), and both terminals are closed.

## Fixtures

Each file in `test/fixtures/` is one command's `--json` output. The files are scrubbed by `spike/scrub-fixtures.mjs`:

- emails, tokens (`gh*_`, `github_pat_`) and the owner's login are replaced
- home paths (`/Users/<name>`, `/home/<name>`) become `~`
- GitHub user ids are set to 1, and avatars are blanked
- `body`, `preview` and `lastAssistantMessage` are cut to 160 characters, except escalation bodies, which are kept whole
- `gh-sub-issues` is cut to three issues
- `agent list` and `terminal list` keep only the scratch workspace

| fixture | command |
|---|---|
| `gh-sub-issues.json` | `gh api repos/<owner>/orca-plugins/issues/11/sub_issues` |
| `orca-task-list.json`, `-full` | `orca orchestration task-list --run <run> --json [--full]`; `-full` is after the note |
| `orca-task-update-note.json` | `orca orchestration task-update --task <t> --note … --json` |
| `orca-worker-start.json` | `orca orchestration worker-start --task <t> --agent claude --model claude-haiku-4-5 --effort low --json` |
| `orca-worker-list.json`, `-full`, `-asking`, `-stopped` | `orca orchestration worker-list --run <run> --json [--full]`, at each point in the worker's life; `-full` is after the note, at the permission prompt |
| `orca-worker-list-unbound.json` | `env -u ORCA_TERMINAL_HANDLE orca orchestration worker-list --json` |
| `orca-worker-show-full.json`, `orca-worker-show-full-with-note.json`, `orca-worker-show-stopped.json` | `orca orchestration worker-show --dispatch <id> --json --full` |
| `orca-gate-list.json` | `orca orchestration gate-list --run <run> --json` |
| `orca-run-create.json`, `orca-run-list-full.json`, `orca-run-show-full.json` | `orchestration run-create`, `run-list --full`, `run-show --id <run> --full` |
| `orca-ask.json`, `orca-inbox.json`, `orca-reply.json`, `orca-reply-no-from.json`, `orca-inbox-dispatch-after-reply.json` | the question round trip in #20 item 1 |
| `orca-agent-list.json` | `orca agent list --json` |
| `orca-terminal-list.json`, `orca-terminal-create.json`, `orca-terminal-send.json`, `orca-terminal-read.json` | `orca terminal list`, `create`, `send` and `read --cursor` |
| `orca-terminal-read-truncated.json` | `orca terminal read --cursor <n> --json` after the 169 KB one-line `gh` output |
| `orca-plugin-check.json` | `orca plugin check spike/probe-plugin --json`, with the grant wording |

To re-record:

1. Run the commands into a folder. `node spike/cli-probe.mjs <outDir> [runId] [dispatchId]` records the read commands.
2. Run `node spike/scrub-fixtures.mjs <rawDir> plugins/session-activity/test/fixtures`.
