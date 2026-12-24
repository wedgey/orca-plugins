# Command Queue for Orca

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
- **Prioritized workspaces.** Give a workspace priority in the **Priority** tab. Its new runs then join
  above the runs of other workspaces, and below prioritized runs that already wait. A running command
  never stops for them. This needs Orca: a CLI that uses its own file queue has no workspace priority.
- **Controls.** Stop a run or remove a waiting one (both after a confirmation), and move a waiting run
  up or down past any other run in its lane. In a host's own file queue, a normal run cannot pass a gate
  run. If the broker stops in the second after you remove a run, the run can still start.
- **Use against capacity.** Slots, CPU, memory and swap in use, each as a part of its total, for the
  fullest host or for all hosts. SSH hosts report these also when they run nothing. Windows hosts do
  not report swap.
- **Status bar.** Shows `queue <busy>/<slots> +<waiting>`. It changes to a warning tone when the
  load is high or a run stalls.
- **Agent hooks.** Optional hooks for Claude Code, Codex and Antigravity send heavy commands into
  the queue. A test run skips the queue only when it names 1 or 2 test files and no folder. A name
  filter such as `-t` does not make a run small. `pnpm --filter <package> test` queues also. To let
  the check of a small package skip, add it to the light commands, word for word as agents type it.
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
- It keeps one more SSH connection to each of those hosts while Orca uses the host. That connection reads
  CPU, memory and swap every 10 seconds.
- Remote setup writes `~/.agents/bin/command-queue`, `~/.agents/command-queue/cli.mjs` and
  `~/.agents/command-queue/broker.json` on each SSH host. If you turn on the agent hooks, it also
  edits the hook settings of Claude Code, Codex or Antigravity on that host.
- It reads Orca workspace and agent status to label runs. It asks each Orca server that you saved in Orca
  for its workspaces, through the `orca` command. It saves the ids and names of the workspaces
  that you give priority in its own config file.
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
