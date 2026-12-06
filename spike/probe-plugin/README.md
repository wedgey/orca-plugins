# Spike 18 probe

A `trusted-worker` plugin for spike #18. Its worker's `cli.probe` request runs `gh` and `orca` with `execFile` (`src/cli.ts`), first by bare name on `PATH`, then by the absolute paths the decision falls back to, and reports each call's time, exit code, byte count and top-level keys. The "Spike 18 probe" panel shows the result after **Run probe**.

- Run it headless: `SPIKE_RUN=<run id> orca plugin test .` (without `SPIKE_RUN` the orchestration calls are unscoped).
- Run it in the desktop app: the Mac steps in [`plugins/session-activity/docs/spike.md`](../../plugins/session-activity/docs/spike.md#desktop-steps-that-would-confirm-it-mac).
