// Turns the raw spike outputs into committed fixtures: node spike/scrub-fixtures.mjs <rawDir> <fixturesDir>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [rawDir, outDir] = process.argv.slice(2);
const SCRATCH = '/var/tmp/spike18/repo';

// fixture name -> raw file
const FILES = {
  'gh-sub-issues': 'gh-sub-issues.json',
  'orca-task-list': 'task-list.json',
  'orca-task-list-full': 'after-note-task-list_--full.json',
  'orca-task-update-note': 'task-update-note.json',
  'orca-worker-start': 'worker-start.json',
  'orca-worker-list': 'worker-list.json',
  'orca-worker-list-full': 'after-note-worker-list_--full.json',
  'orca-worker-list-asking': 'worker-list-asking.json',
  'orca-worker-list-stopped': 'worker-list-stopped.json',
  'orca-worker-list-unbound': 'worker-list-unbound.json',
  'orca-worker-show-full': 'worker-show-full.json',
  'orca-worker-show-full-with-note': 'ws.json',
  'orca-worker-show-stopped': 'worker-show-stopped.json',
  'orca-gate-list': 'gate-list.json',
  'orca-run-create': 'run-create.json',
  'orca-run-list-full': 'run-list-full.json',
  'orca-run-show-full': 'run-show-full.json',
  'orca-ask': 'ask.json',
  'orca-inbox': 'inbox.json',
  'orca-inbox-dispatch-after-reply': 'inbox-dispatch.json',
  'orca-reply': 'reply.json',
  'orca-reply-no-from': 'reply-nofrom.json',
  'orca-agent-list': 'agent-list-blocked.json',
  'orca-terminal-list': 'terminal-list.json',
  'orca-terminal-create': 'terminal-create.json',
  'orca-terminal-send': 'fallback-send.json',
  'orca-terminal-read': 'fallback-read.json',
  'orca-terminal-read-truncated': 'fallback-big.json',
  'orca-plugin-check': 'plugin-check-caps.json',
};

const trim = (s, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s);

function scrubString(s) {
  return s
    .replace(/(?<![\w.+-])(?!git@)[\w.+-]+@[\w-]+\.[\w.-]+/g, 'redacted-email')
    .replace(/gh[pousr]_[A-Za-z0-9]+|github_pat_\w+/g, 'gh_redacted')
    .replace(/\/(?:Users|home)\/[^/\s"']+/g, '~')
    .replace(/wedgey/gi, 'owner')
    .replace(/Desmond/g, 'Owner');
}

function scrub(v, key) {
  if (typeof v === 'string') {
    if (key === 'body' || key === 'lastAssistantMessage' || key === 'preview') return trim(scrubString(v));
    if (key === 'avatar_url' || key === 'gravatar_id') return '';
    return scrubString(v);
  }
  if (Array.isArray(v)) return v.map((x) => scrub(x, key));
  if (v && typeof v === 'object' && 'login' in v) return Object.fromEntries(Object.entries({ ...v, id: 1, node_id: 'U_redacted' }).map(([k, x]) => [k, scrub(x, k)]));
  // An escalation's body is kept whole: it carries the deny hint #20 reads.
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x, k === 'body' && v.type === 'escalation' ? 'escalationBody' : k)]));
  return v;
}

// A shape fixture: three sub-issues are enough, and the repository object repeats in each.
const onlyScratch = {
  'gh-sub-issues': (j) => j.slice(0, 3),
  'orca-agent-list': (j) => ({ ...j, result: { ...j.result, agents: j.result.agents.filter((a) => a.worktreeId?.endsWith(SCRATCH)) } }),
  'orca-terminal-list': (j) => ({ ...j, result: { ...j.result, terminals: j.result.terminals.filter((t) => t.worktreePath === SCRATCH),
    topologyRevisions: Object.fromEntries(Object.entries(j.result.topologyRevisions).filter(([k]) => k.endsWith(SCRATCH))) } }),
};

mkdirSync(outDir, { recursive: true });
for (const [name, file] of Object.entries(FILES)) {
  let json = JSON.parse(readFileSync(join(rawDir, file), 'utf8'));
  if (onlyScratch[name]) json = onlyScratch[name](json);
  writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(scrub(json), null, 2)}\n`);
}
