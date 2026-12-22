# orca-plugins

Orca plugins by wedgey. An npm-workspaces monorepo: each plugin lives in `plugins/<id>`.

| Plugin | What it does |
|---|---|
| `plugins/session-activity` | A right-sidebar panel that shows what the focused workspace and the workspaces made from it work on, with or without a ticket, and which agents need you. Needs Orca 1.4.318 or newer. |
| `plugins/command-queue` | Queues heavy tests, builds and e2e runs from parallel agents across local, SSH and devcontainer hosts. See [its README](plugins/command-queue/README.md). |

## Install a plugin

Add this repository as a catalog in Orca (it serves `orca-catalog.json` from the root), then install
**Session Activity** or **Command Queue** from the plugin list. Orca installs each plugin from its committed files, so no
build is needed on your machine.

## What Session Activity shows

- **Subtasks.** A ticket's row shows its GitHub sub-issues or Jira subtasks, as an epic shows its tickets. The ticket's lane does them.
- **A to-do list without a ticket.** A session's card shows the tasks of its own Orca run. If the session has no list, press
  **Ask for a to-do list** on the card: the panel sends the session one prompt that asks it to keep one.
- **Links.** Issue and PR links open in Orca's browser, beside the focused workspace. If Orca cannot open one, a second press opens your
  system browser.

## The orchestrator skill

Session Activity installs its `run-epic` skill when its worker starts, the same way Orca installs its
own skills: the file goes to `~/.agents/skills/run-epic/`, with a link in each agent skills folder
that already exists (such as `~/.claude/skills`). When Orca stops the plugin (quit, disable,
uninstall or update), the plugin removes the file and its links again. If Orca crashes, the skill
stays until the next time Orca starts and stops the plugin. Two Orca profiles share one skill folder,
so when one profile quits, the skill goes away for the other until it starts the plugin again. If you edit the file, the plugin leaves it alone and does not remove it. The Start epic button does not need the skill; it puts
the same instructions in the prompt. By default the prompt also asks the orchestrator to load `run-epic`;
clear the Orchestrator skill setting to turn that off, or set it to another skill's name. If you copied `skill/` by hand before, delete
`~/.claude/skills/session-activity`.

## Develop

Needs the `orca` CLI on your PATH.

```sh
npm install
npm run check                                  # runs each plugin's check
orca plugin dev watch plugins/session-activity # load a plugin in the Orca desktop app
orca plugin dev watch plugins/command-queue
```

### Screenshots (macOS)

`plugins/session-activity/scripts/capture-screenshots.sh` shoots every scenario in `src/panel.check.ts` from mock
data, at 350 and 220 px, dark and light, into `plugins/session-activity/.orca/shots/proof/` with an `index.html` to
look through them. It also writes the catalog listing screenshots to `plugins/session-activity/assets/screenshots/`.
It needs only the `orca` CLI and macOS, not Node or git: copy the `plugins/session-activity` folder to the Mac
(without `node_modules`) and run it from there. `dist/` is committed, so rebuild only after you change `src/`.
Pass a `grep -E` regex to shoot some scenarios only:

```sh
cd session-activity
scripts/capture-screenshots.sh            # all scenarios, then listing shots
scripts/capture-screenshots.sh 'start-'   # Start epic scenarios only
```

It hides Orca while it shoots. macOS may ask once to let your terminal control System Events.

Rules for every change are in [AGENTS.md](./AGENTS.md).
