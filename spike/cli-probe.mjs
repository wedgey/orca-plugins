// Times each CLI call through node:child_process execFile, the call a plugin worker would make.
// Usage: node spike/cli-probe.mjs <outDir> [runId] [dispatchId]
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [outDir, runId, dispatchId] = process.argv.slice(2);
const run = runId ? ['--run', runId] : [];
const calls = {
  'gh-sub-issues': ['gh', ['api', 'repos/wedgey/orca-plugins/issues/11/sub_issues']],
  'task-list': ['orca', ['orchestration', 'task-list', ...run, '--json']],
  'worker-list': ['orca', ['orchestration', 'worker-list', ...run, '--json']],
  'worker-list-full': ['orca', ['orchestration', 'worker-list', ...run, '--json', '--full']],
  'gate-list': ['orca', ['orchestration', 'gate-list', ...run, '--json']],
  'agent-list': ['orca', ['agent', 'list', '--json']],
  ...(dispatchId && { 'worker-show-full': ['orca', ['orchestration', 'worker-show', '--dispatch', dispatchId, '--json', '--full']] }),
};

const call = (file, args) => new Promise((resolve) => {
  const t = performance.now();
  execFile(file, args, { maxBuffer: 16 << 20, timeout: 30_000 }, (err, stdout, stderr) =>
    resolve({ ms: Math.round(performance.now() - t), code: err?.code ?? 0, stdout, stderr }));
});

for (const [name, [file, args]] of Object.entries(calls)) {
  const r = await call(file, args);
  let parsed = true;
  try { JSON.parse(r.stdout); } catch { parsed = false; }
  writeFileSync(`${outDir}/${name}.json`, r.stdout);
  console.log(JSON.stringify({ name, cmd: [file, ...args].join(' '), ms: r.ms, exit: r.code, json: parsed, bytes: Buffer.byteLength(r.stdout), stderr: r.stderr.slice(0, 200) }));
}
