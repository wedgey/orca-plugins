# orca-plugins

Orca plugins by wedgey. An npm-workspaces monorepo: each plugin lives in `plugins/<id>`.

| Plugin | What it does |
|---|---|
| `plugins/session-activity` | A right-sidebar panel that shows the agent sessions of an epic and which of them need you. |

## Install a plugin

Add this repository as a catalog in Orca (it serves `orca-catalog.json` from the root), then install
**Session Activity** from the plugin list. Orca installs from the committed `dist/`, so no build is
needed on your machine. Release tags are plain (`v0.1.0`).

## Install the orchestrator skill

The `skill/` folder (added by #20; ported from the epic playbook; its content is ticket #20's contract work)
is the skill that drives the plugin's worker. Copy it into your agent's skills folder:

```sh
cp -r skill ~/.claude/skills/session-activity
```

## Develop

Needs the `orca` CLI on your PATH.

```sh
npm install
npm run check                                  # typecheck, build, stale-dist guard, tests, orca plugin check
orca plugin dev watch plugins/session-activity # load the plugin in the Orca desktop app
```

Rules for every change are in [AGENTS.md](./AGENTS.md).
