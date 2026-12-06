# AGENTS.md - orca-plugins

Orca plugins in an npm-workspaces monorepo. Each plugin is its own catalog entry:

- `plugins/session-activity` (plugin key `wedgey.session-activity`). The sections below are its rules.
- `plugins/command-queue` (plugin key `wedgey.command-queue`). Its own README "Development" section holds its rules: `npm run check` in the plugin, `orca plugin check plugins/command-queue`, and a rebuilt, committed `dist/cli.mjs` when `src/` changes.

## session-activity

- **Panel id:** `session-activity` (panel `Session Activity`, `orca-plugin.json`). Every Match proof line uses it for `<panel-id>`.
- **Layout:** `src/panel.tsx` imports one file per area from `src/panel/`. `src/panel.check.ts` imports scenario arrays from `src/scenarios/<area>.ts`. Later tickets add files; they do not reshape this.
- **Worker:** `src/worker.ts`. Manifest `main` and the panel `entry` point at `dist/`, not `src/`.

## Rules for every ticket

1. Tests first (`*.test.ts(x)` beside the code, run by `orca plugin test`).
2. `npm run check` is clean before a PR is ready. It runs, in the plugin: typecheck (`orca plugin types` then `tsc`), build, the stale-dist guard, tests, and `orca plugin check`.
3. `orca plugin check plugins/session-activity` passes every scenario in `src/scenarios/`. A new panel state gets a scenario.
4. `dist/` is committed and rebuilt (`npm run build`) in the same commit as the `src/` change. The catalog installs from the commit; `check:dist` fails when `dist/` is stale.
5. Components atoms only: use what `orca` exports (`Stack`, `Row`, `Text`, ...). No HTML panel, no custom CSS.
6. Lucide icon names only, from the manifest's icon list.
7. Text floor is 12 px.
8. Capabilities stay minimal; add one only when a ticket needs it, and say so in the PR.

## Notes

- `orca plugin check` reads scenarios from `<entry>.check.ts` beside the entry. Because the entry is `dist/panel.js`, the build also emits `dist/panel.check.js`.
- `orca plugin shot` and `orca plugin dev watch` need the Orca desktop app; the headless CLI cannot run them.
- Commits are Conventional Commits. The repo has no CI: "green" means `npm run check` passes locally.
- `orca-catalog.json` pins each release to a commit and content hash. A release is `orca plugin release-entry plugins/<id>` run on the committed HEAD, pasted in; only a release PR does that, ordinary changes leave the catalog alone. Each plugin has its own version; one repo tag (`vX.Y.Z`) publishes the catalog. A published version is never re-pinned: bump `version` for a new release. The pin is a commit SHA, so merge release PRs with a merge commit (not squash or rebase), or refresh the pin right after.
