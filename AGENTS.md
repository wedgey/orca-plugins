# AGENTS.md - orca-plugins

Orca plugins in an npm-workspaces monorepo. Plugins:

- `plugins/session-activity` (plugin key `wedgey.session-activity`)
- `plugins/command-queue` (plugin key `wedgey.command-queue`)

## Every plugin

- Commits are Conventional Commits. The repo has no CI: "green" means the root `npm run check` passes locally. It runs each plugin's `check`.
- `orca plugin check plugins/<id>` passes every scenario before a PR is ready.
- `orca plugin shot` and `orca plugin dev watch` need the Orca desktop app; the headless CLI cannot run them.
- `orca-catalog.json` pins each release to a commit and content hash. A release is `orca plugin release-entry plugins/<id>` run on the committed HEAD, pasted in; only a release PR does that, ordinary changes leave the catalog alone. Each plugin has its own `version`. A published version is never re-pinned: bump `version` for a new release. The pin is a commit SHA, so merge release PRs with a merge commit (not squash or rebase), or refresh the pin right after.

## session-activity

- **Panel id:** `session-activity` (panel `Session Activity`, `orca-plugin.json`). Every Match proof line uses it for `<panel-id>`.
- **Layout:** `src/panel.tsx` imports one file per area from `src/panel/`. `src/panel.check.ts` imports scenario arrays from `src/scenarios/<area>.ts`. Later tickets add files; they do not reshape this.
- **Worker:** `src/worker.ts`. Manifest `main` and the panel `entry` point at `dist/`, not `src/`.

### Rules

1. Tests first (`*.test.ts(x)` beside the code, run by `orca plugin test`).
2. `npm run check` in the plugin is clean. It runs typecheck (`orca plugin types` then `tsc`), build, the stale-dist guard, tests, and `orca plugin check`.
3. Every panel state has a scenario in `src/scenarios/`.
4. `dist/` is committed and rebuilt (`npm run build`) in the same commit as the `src/` change. `check:dist` fails when `dist/` is stale.
5. Components atoms only: use what `orca` exports (`Stack`, `Row`, `Text`, ...). No HTML panel, no custom CSS.
6. Lucide icon names only, from the manifest's icon list.
7. Text floor is 12 px.
8. Capabilities stay minimal; add one only when a ticket needs it, and say so in the PR.

### Notes

- `orca plugin check` reads scenarios from `<entry>.check.ts` beside the entry. Because the entry is `dist/panel.js`, the build also emits `dist/panel.check.js`.

## command-queue

- **Panel id:** `queue`. Manifest `main` is `src/worker/main.ts` and the panel `entry` is `src/panel/panel.tsx`; Orca loads them from source.
- **Scenarios:** `src/panel/panel.check.ts`.

### Rules

1. Tests first, in `test/**/*.test.ts`, run by `node --test`.
2. `npm run check` in the plugin is clean. It runs typecheck, the plugin typecheck (`tsconfig.plugin.json`), the CLI build and tests. It does not run `orca plugin check` or the panel's press tests (`npm run test:panel`, `src/panel/*.test.tsx`): run those too.
3. `dist/cli.mjs` is committed and rebuilt (`npm run build:cli`) in the same commit as the `src/` change.
