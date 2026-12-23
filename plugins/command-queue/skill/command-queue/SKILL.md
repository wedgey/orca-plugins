---
name: command-queue
description: Run heavy tests, builds, typechecks, and e2e suites through the Command Queue Orca plugin across local and SSH hosts so parallel agents never overload a machine or collide on shared resources.
---

# Command Queue

When running full test suites, typechecks, builds, or end-to-end tests across parallel workspaces or SSH hosts, route them through `~/.agents/bin/command-queue`:

```sh
~/.agents/bin/command-queue run --queue=tests -- bash -c 'pnpm test'
~/.agents/bin/command-queue run --queue=e2e -- bash -c 'pnpm e2e'
```

## Rules

- Run full suites (`tests`, `e2e`, `build`, `typecheck`) through `command-queue run` and run them in the **background** when the queue may be busy.
- A unit test run skips the queue only when it names 1 or 2 test files and no folder (for example `vitest run foo.test.ts` or `pytest tests/test_a.py::test_one`). A name filter alone (`-t`, `-k`, `--grep`), a folder, a glob or a shell variable queues. `pnpm --filter <package>` and `turbo --filter` queue like the unfiltered command. Every `e2e` run always queues.
- Never queue watch modes (`--watch`, `vitest dev`) -- they never exit and would hold a slot forever.
- Never sleep-poll while waiting for a queued run. Wait for the command's completion notice.
- Use `--priority=gate` only for final pre-merge verification gates.
- Check live queue state with `~/.agents/bin/command-queue status` (or `--json`).
- Do not call `stop` or `move` on another agent's run unless the user asks.
- To declare repo-specific heavy or light commands, add `.orca/command-queue.json` at the repo root:

```json
{
  "heavy": { "tests": ["pnpm verify"], "e2e": ["pnpm e2e:video"] },
  "light": ["pnpm build:docs"]
}
```
