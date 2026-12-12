# Command Queue for Orca

## Claude Code on a Mac — fork profile

This fork adds an opt-in `claude-macos` profile. The original implementation and MIT
copyright belong to [wedgey/orca-plugins](https://github.com/wedgey/orca-plugins).
The legacy and SSH modes below keep their previous behavior.

The Mac profile queues **all recognized finite heavy runs**, including one test file,
package-filtered tests, lint, typecheck, build and verify. All lanes and repositories
share one machine budget, initially **one running process family**. A task in `tests`
and a task in `e2e` compete for that same budget. Per-run slot flags can only lower
the policy limit.

Local runs use the same persistent gate whether Orca is open, closed, restarting or
unreachable. The HTTP broker observes this gate rather than granting another local
budget. A missing heartbeat does not free running work. A separate process group,
start identities and a startup barrier retain the reservation if the wrapper dies.
Nested queue calls verify real ancestry and serialize sibling calls inside the family.

### Explicit setup

After installing this fork and its launcher in Orca, run:

```sh
~/.agents/bin/command-queue setup claude-macos
~/.agents/bin/command-queue doctor
~/.agents/bin/command-queue config get
```

Setup writes `~/.agents/command-queue/config.json`, installs the launcher, and adds only
the Claude `PreToolUse` hook in `~/.claude/settings.json`. It preserves existing hooks
and permissions, keeps the original settings in `backup/claude-original.json`, and
is idempotent. Running a test or loading a panel does not install a user hook.
Restart existing Claude sessions after setup so they load the hook.

The hook changes `tool_input.command` through `updatedInput`, without returning an
`allow` decision. Claude still applies its permission policy. The same classifier
is used by Orca's Bash hook and the standalone hook when Orca is offline. The latter
is required to cover Claude sessions outside Orca. Custom Claude configuration homes
need the equivalent hook in that home's settings; setup currently targets the default home.

The gate lives in `~/.agents/command-queue/machine-state`, independent of project cwd,
worktrees, `COMMAND_QUEUE_HOME` and `COMMAND_QUEUE_DIR`. Once the canonical Mac profile
is active, those legacy path overrides and `CI=1` do not choose a different budget.
The transaction lock uses macOS `/usr/bin/lockf` with an inherited file descriptor;
its permanent lock file must not be deleted during work. Unsupported process
inspection, corrupt state or a missing lock helper prevents admission.

```sh
~/.agents/bin/command-queue config set machineSlots=1 workerBudget=2 turboConcurrency=2
~/.agents/bin/command-queue run --queue=tests -- pnpm verify:changed
~/.agents/bin/command-queue status
```

The panel reads this same state and supports stop and priority reordering. Let the
queued command wait; do not start a second copy or bypass the queue. Do not remove
the profile or delete its state while work remains active.

### Worker budget and project integration

The profile exports `VITEST_MAX_WORKERS`, `TURBO_CONCURRENCY` and these integration
variables, initially 2: `COMMAND_QUEUE_MAX_WORKERS`,
`COMMAND_QUEUE_TURBO_CONCURRENCY`, `COMMAND_QUEUE_API_SHARDS`.
Smaller explicit limits are retained. Known direct argv for Vitest, Jest, Playwright,
Node test and Turbo are capped, including supported package-manager exec wrappers.
Turbo's `--parallel` is removed in this adapter because it ignores concurrency.
Literal single shell commands can be adapted safely; compound shell scripts keep
their original text and inherit the budget environment.

**This is not an OS CPU/RAM quota.** A custom script must consume the budget. The
existing eshop API runner accepts `--shards`; it does not yet read these variables.
Its caller must map the budget explicitly, for example:

```js
const requested = Number(process.env.COMMAND_QUEUE_API_SHARDS || 2)
const shards = Number.isInteger(requested) && requested > 0 ? Math.min(requested, 2) : 2
const command = ['node', 'scripts/api-test-parallel.mjs', '--shards', String(shards)]
// Pass command to the existing runner entrypoint; retain its arguments and exit code.
```

For `verify:all` / `pnpm test`, apply that integration inside the custom runner or
its caller, not only to a manual top-level command. The plugin cannot infer or
rewrite every subprocess spawned by arbitrary JavaScript.

Turbo's strict env mode also requires passing the cooperating budget and nested
lease variables to tasks. Add these entries to existing `globalPassThroughEnv`:

```json
[
  "COMMAND_QUEUE_MACHINE_LEASE", "COMMAND_QUEUE_HELD",
  "COMMAND_QUEUE_MAX_WORKERS", "COMMAND_QUEUE_TURBO_CONCURRENCY",
  "COMMAND_QUEUE_API_SHARDS", "VITEST_MAX_WORKERS", "TURBO_CONCURRENCY"
]
```

Keep `envMode: "strict"`. Repository-specific command prefixes can still be declared
in `.orca/command-queue.json`; the profile additionally recognizes the eshop verify,
parallel API and `node ace test` entrypoints. Unknown scripts require an explicit rule.

### Coverage and removal

Supported target: Claude Code Bash on macOS, with the standalone global hook installed.
Codex and other agents retain legacy coverage and are not the enforcement target
of this profile. Ordinary test/build process families are tracked; a program that
deliberately daemonizes into another session requires separate integration. A user
or process with the same filesystem privileges can alter settings, so this is not
a security sandbox against hostile code.

Use the panel's uninstall after finishing/stopping active work. It removes its own
hook entries and keeps unrelated hooks and permissions. In the Mac profile it
atomically closes admission and retains the closed gate, permanent lock, canonical
profile marker and backups. A concurrent caller cannot create a fresh second gate.
Explicit setup reopens it after confirming that no work remains. Inspect the saved original
settings before manually restoring a whole file, because other tools may have
changed it since setup. Do not run this fork and a separately configured upstream
queue as two independent enforcement systems.

## Legacy profile

Run many coding agents in parallel without overloading your machine. Command Queue is an
[Orca](https://github.com/stablyai/orca) plugin that puts heavy commands (test suites, typechecks,
builds, e2e runs) into a queue with a fixed number of slots. It works on your local machine, on
SSH hosts, and in devcontainers, and it shows every run in one Orca panel.

[Open in Orca](https://orca.dev/plugins/wedgey.command-queue?catalog=community)

![The Command Queue panel with test runs from a laptop, an SSH build box and a devcontainer sharing one queue](assets/screenshots/listing-queue.png)

## Why

When five agents each start `pnpm test` at the same time, the machine runs out of CPU and memory.
Tests time out, and every agent sees failures that are not real. Command Queue lets only a set
number of heavy runs start at once. The other runs wait and start when a slot is free.

## Features

- **Queues with slots.** The built-in `tests` and `e2e` lanes, plus any custom lanes you add (for
  example `db-migrate` or `docker-build`). Each lane has its own slot count.
- **Live progress.** Progress bars and pass/fail counts for Playwright, Vitest, Jest, pytest, Go,
  Cargo, PHPUnit/Pest and `node --test`, with CPU and memory use for each run.
- **Stall warnings.** The panel warns you when a run prints no output for a set time.
- **Controls.** Stop a run (after a confirmation), or move a waiting run to the top, up or down.
- **Status bar.** Shows `queue <busy>/<slots> +<waiting>`. It changes to a warning tone when the
  load is high or a run stalls.
- **Agent hooks.** Optional hooks for Claude Code, Codex and Antigravity send heavy commands into
  the queue. Scoped runs, such as one test file, do not queue.
- **Memory guard.** Slot 0 always starts. Extra slots wait until the host has enough free memory.

## SSH hosts and devcontainers

Command Queue works across every host that Orca reaches over SSH. This includes devcontainers (for
example DevPod workspaces) and remote build machines.

- **One panel for all hosts.** Runs on local, SSH and devcontainer hosts show in the same panel.
- **Three queue scopes:**
  - *Per host*: each host has its own queues.
  - *Host groups*: hosts in the same named group share one queue for each lane.
  - *All hosts*: every host shares one global queue for each lane.
- **One-click remote setup.** The panel copies a single-file CLI with no dependencies to the
  remote host. It works on Linux, macOS and Windows hosts. It can also install the agent hooks.
- **Fallback.** When the SSH tunnel drops, each host continues to queue with its own local file
  queue.

## Screenshots

| | |
|---|---|
| ![Lanes tab with the tests, e2e and docker-build lanes](assets/screenshots/panel-lanes.png) | ![Hosts tab with a laptop, an SSH build box and a DevPod devcontainer](assets/screenshots/panel-hosts.png) |
| ![Settings tab with queue scope and slot counts](assets/screenshots/panel-settings.png) | ![Queue tab in the light theme](assets/screenshots/panel-queue-light.png) |

## What this plugin can do on your machine

This plugin uses Orca's `trusted-worker` profile. It runs its own Node.js process with your user
account's access. Read this list before you install it:

- It starts a broker that listens on `127.0.0.1` by default (the `brokerBind` config key changes
  this). Every request must carry a random token.
- It opens reverse SSH tunnels (`ssh -N -R …`) to the SSH hosts that you set up.
- Remote setup writes `~/.agents/bin/command-queue`, `~/.agents/command-queue/cli.mjs` and
  `~/.agents/command-queue/broker.json` on each SSH host. If you turn on the agent hooks, it also
  edits the hook settings of Claude Code, Codex or Antigravity on that host.
- It reads Orca workspace and agent status to label runs.
- It collects no analytics and sends no data to any outside service.

## Install

In Orca, open **Settings → Plugins**, search for **Command Queue**, and press **Install**. You can
also use the [Open in Orca](https://orca.dev/plugins/wedgey.command-queue?catalog=community) link.

Then open the **Command Queue** panel from the right sidebar or from the status bar.

## Uninstall

Orca does not tell a plugin when you remove it. The hooks, the CLI and the launcher are in
`~/.agents` on each host, and they stay when you remove the plugin. So before you remove it, open
**Settings → Uninstall everything** in the panel. This removes them on this machine and on every SSH
host with a setup. If a host cannot be reached, the panel names it, and you remove Command Queue
from that host by hand.

## Use from an agent or a terminal

```sh
command-queue run [--queue=<lane>] [--slots=<n>] [--priority=gate|normal] [--timeout=<min>] -- <command...>
command-queue status [--json]
command-queue stop <lane> <slot> [--host=<hostId>]
command-queue move <ticket> top|up|down
command-queue lane list | set <id> [--slots=<n>] | rm <id> | add-cmd <id> <command> | rm-cmd <id> <command>
command-queue group list | set <id> <name> <hostId,...> | rm <id>
command-queue config get | set key=value ...
command-queue hook <claude|codex|antigravity>
command-queue install-hooks | uninstall-hooks
command-queue doctor
```

To mark repo-specific commands as heavy or light, add `.orca/command-queue.json` at the repo root:

```json
{
  "heavy": { "tests": ["pnpm verify"], "e2e": ["pnpm e2e:video"] },
  "light": ["pnpm build:docs"]
}
```

The longest matching command prefix wins. Set `COMMAND_QUEUE_HOOKS=off` to skip the queue for one
command.

## Development

```sh
npm install
npm run build:cli        # builds dist/cli.mjs (committed, because Orca installs without a build step)
npm run typecheck        # core, CLI and tests
npm run typecheck:plugin # worker and panel against the Orca plugin typings
npm test                 # node:test suite
npm run check            # all of the above
orca plugin dev watch .  # load into Orca and stream logs (run from plugins/command-queue)
```

Rebuild and commit `dist/cli.mjs` when you change `src/`.

`scripts/capture-screenshots.sh` makes the screenshots. It draws the panel from the mock data in
`src/panel/panel.check.ts` with `orca plugin shot --scenario`, so no real host or project shows.

## License

[MIT](LICENSE) © 2026 Desmond Poon
