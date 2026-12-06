# orca-plugins

Orca plugins by wedgey. An npm-workspaces monorepo: each plugin lives in `plugins/<id>`.

| Plugin | What it does |
|---|---|
| `plugins/session-activity` | A right-sidebar panel that shows the agent sessions of an epic and which of them need you. |
| `plugins/command-queue` | Queues heavy tests, builds and e2e runs from parallel agents across local, SSH and devcontainer hosts. See [its README](plugins/command-queue/README.md). |

## Install a plugin

Add this repository as a catalog in Orca (it serves `orca-catalog.json` from the root), then install
**Session Activity** or **Command Queue** from the plugin list. Orca installs each plugin from its committed files, so no
build is needed on your machine.

## Install the orchestrator skill

Session Activity's `plugins/session-activity/skill/` folder is the skill that drives its worker. Copy it
into your agent's skills folder:

```sh
cp -r plugins/session-activity/skill ~/.claude/skills/session-activity
```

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
