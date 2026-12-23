/**
 * Heavy command classifier, repo/box config parser, and anti-laundering unwrapper.
 * Reads the repo's `.orca/command-queue.json`.
 */

import { codeTexts, commandSegments, segments, shellBodies, shellQuote, shellWords } from './shell.ts'
import type { ParsedQueueRules, RepoQueueRule } from './types.ts'
import { waitLoopReason } from './wait-loop.ts'

export const BYPASS_ENV = 'COMMAND_QUEUE_HOOKS'
export const MANAGED_ENV = 'COMMAND_QUEUE_MANAGED'
export const CONFIG_ENV = 'COMMAND_QUEUE_CONFIG'
export const REPO_CONFIGS = ['.orca/command-queue.json'] as const
export const BYPASS_HINT = `If this is a false positive, prefix the command with ${BYPASS_ENV}=off.`

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const INFO_ANYWHERE = new Set([
  '--version',
  '--help',
  '--collect-only',
  '--co',
  '--fixtures',
  '--markers',
  '--listTests',
  '--list-tests',
  '--showConfig',
  '--list',
])
const PYTEST = new Set(['pytest', 'py.test'])
const WATCH = /^--(watch|watchAll)(=(?!false)|$)/
/** For these, `--ui` names a style, not the watch screen. */
const UI_STYLE_TOOLS = new Set(['mocha', 'turbo'])
const WATCH_SHORT_TOOLS = new Set(['tsc', 'vitest'])
/** `-w`, but not `-w 4`, which is a number of workers. */
const watchesShort = (args: string[]) => args.some((a, i) => a === '-w' && !/^\d/.test(args[i + 1] ?? ''))
const VITEST_NO_RUN = new Set(['watch', 'dev', 'list'])
const SOURCE_FILE = /\.(py|[cm]?[jt]sx?|rb|exs?|go|rs|java|kt|cs|swift|php)(:\d+)*$/
/** Flags of the test runners that take the next word. If one is missing and its value is a source file, a full run skips the queue. */
const VALUE_FLAGS = new Set(
  [
    '-c -e -f -g -k -m -n -o -p -r -t -W',
    '--config --configuration --config-file --project --projects --selectProjects --root --rootDir --rootdir --roots --dir --basetemp --confcutdir',
    '--testNamePattern --test-name-pattern --test-skip-pattern --grep --fgrep --filter --testPathPattern --testPathPatterns --testPathIgnorePatterns',
    '--reporter --reporters --test-reporter --test-reporter-destination --outputFile --junitxml --log-junit --log-level --tb --durations',
    '--environment --env --env-file --pool --mode --browser --shard --test-shard --seed --dist',
    '--maxWorkers --minWorkers --testTimeout --hookTimeout --teardownTimeout --timeout --maxfail --retry --retries',
    '--exclude --include --only --ignore --deselect --group --exclude-group --testsuite --logger --framework',
    '--cov --cov-report --cov-config --coverageReporters --coverageProvider --coverageDirectory --collectCoverageFrom',
    '--import --require --loader --experimental-loader --import-map --conditions --bootstrap',
    '--globalSetup --globalTeardown --setupFiles --setupFilesAfterEnv --test-global-setup --file',
    '--runner --diff --resolver --testRunner --testEnvironment --testSequencer --testResultsProcessor',
  ].flatMap((line) => line.split(' ')),
)
/** `--coverage.include src/a.ts` */
const DOTTED_FLAG = /^--[\w-]+\./
const WORD = /(?:[^\s"'\\]|\\.|"(?:\\.|[^"\\])*"|'[^']*')+/g
/** Runners match a name by its end, so `test.ts` alone selects nearly every file. */
const MANY_FILES = /[*?{}[\]$`]|^(?:\.\/)?\.?(?:test|spec)\.[cm]?[jt]sx?$/
/** Next.js folders such as `[slug]` and `[[...path]]` are names, not globs. */
const ROUTE_FOLDER = /(?<=^|\/)\[{1,2}(?:\.\.\.)?[\w-]{2,}\]{1,2}(?=\/)/g
const REDIRECT = /\s+\d*(?:>{1,2}|&>|<)&?\s*\S+/g
const SCRIPT = /^(test|build|typecheck|e2e|ci|check|checks|verify)(:.+)?$/
const PM_INSTALL = 'ci'
const NEVER_EXITS = /:(watch|ui|open|dev|headed)(:|$)/
const PM_SHORT = new Set(['test', 'build', 'typecheck', 'e2e'])
const GRADLE_TASKS = new Set(['test', 'build', 'check', 'assemble'])
const MVN_GOALS = new Set(['test', 'verify', 'package', 'install'])
const CARGO_HEAVY = new Set(['test', 'build', 'check', 'clippy', 'nextest'])
const GO_HEAVY = new Set(['test', 'build', 'vet'])
const PM_VALUE_FLAGS = new Set(['-C', '--dir', '--prefix', '--cwd', '-F', '--filter', '--filter-prod'])
const NPM_VALUE_FLAGS = new Set([...PM_VALUE_FLAGS, '-w', '--workspace'])
const QUEUE_NAME = /^[A-Za-z0-9_-]+$/

export const QUEUE_BIN_TOKEN = /(?:^|[\\/])(?:command-queue(?:\.cmd|\.mjs)?|queue\.mjs)["']?$/i

const runsAfter = (first: string | undefined, second: string | undefined) =>
  ((first === 'pnpm' || first === 'yarn') && (second === 'exec' || second === 'dlx')) ||
  ((first === 'npm' || first === 'bundle') && second === 'exec') ||
  ((first === 'uv' || first === 'poetry' || first === 'pipenv') && second === 'run')

const KEYWORDS = new Set(['(', '{', '}', '!', 'if', 'then', 'elif', 'else', 'while', 'until', 'do', '&'])
const PASS_THROUGH = new Set(['nohup', 'exec', 'command', 'sudo'])
const ENV_VALUE_FLAGS = new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string'])

function dropFlags(tokens: string[], valued: (flag: string) => boolean): void {
  while (tokens[0]?.startsWith('-') && tokens[0] !== '-') {
    tokens.splice(0, valued(tokens[0]) ? 2 : 1)
  }
}

export function bypassed(command: string, env: Record<string, string | undefined>): boolean {
  return (
    Boolean(env.CI) ||
    env[BYPASS_ENV] === 'off' ||
    command.includes(`${BYPASS_ENV}=off`)
  )
}

/** Extracts the tool and arguments from a command segment after stripping wrappers and env assignments. */
export function commandHead(segment: string): string[] {
  const tokens = segment
    .replace(/\\\r?\n/g, ' ')
    .replace(/^[\s(]+/, '')
    .replace(/[\s)]+$/, '')
    .split(/\s+/)
    .filter(Boolean)
  for (;;) {
    const [first, second] = tokens
    if (first === undefined) return tokens
    const unquotedFirst = first.replace(/^["']|["']$/g, '')
    if (KEYWORDS.has(unquotedFirst) || ASSIGNMENT.test(unquotedFirst)) {
      tokens.shift()
    } else if (unquotedFirst === 'time') {
      tokens.shift()
      dropFlags(tokens, () => false)
    } else if (unquotedFirst === 'env') {
      tokens.shift()
      dropFlags(tokens, (f) => ENV_VALUE_FLAGS.has(f))
    } else if (PASS_THROUGH.has(unquotedFirst)) {
      if (unquotedFirst === 'command' && /^-[vV]$/.test(second ?? '')) return tokens
      tokens.shift()
      dropFlags(tokens, (f) => f === '-a')
    } else if (unquotedFirst === 'stdbuf') {
      tokens.shift()
      dropFlags(tokens, (f) => /^-[ioe]$/.test(f))
    } else if (unquotedFirst === 'nice') {
      tokens.shift()
      if (tokens[0] === '-n') tokens.splice(0, 2)
      else if (/^-n?\d+$/.test(tokens[0] ?? '')) tokens.shift()
    } else if (unquotedFirst === 'timeout') {
      tokens.shift()
      while (tokens[0]?.startsWith('-')) tokens.splice(0, /^(-[sk]|--signal|--kill-after)$/.test(tokens[0]) ? 2 : 1)
      tokens.shift()
    } else if (unquotedFirst === 'npx' || unquotedFirst === 'bunx' || runsAfter(unquotedFirst, second)) {
      tokens.splice(0, unquotedFirst === 'npx' || unquotedFirst === 'bunx' ? 1 : 2)
      while (tokens[0]?.startsWith('-')) tokens.shift()
    } else if (unquotedFirst === 'python' || unquotedFirst === 'python3') {
      if (second === '-m') tokens.splice(0, 2)
      else return tokens
    } else {
      const normalized = unquotedFirst.replace(/\\/g, '/')
      tokens[0] = normalized.slice(normalized.lastIndexOf('/') + 1).replace(/\.(?:exe|cmd|bat)$/i, '')
      return tokens
    }
  }
}

const positional = (args: string[]) => args.filter((a) => !a.startsWith('-'))
/** The words that a runner passes on to the script: `--` and all after it. */
const afterDashes = (args: string[]) => (args.includes('--') ? args.slice(args.indexOf('--')) : [])
/** The task names of a turbo call. `turbo watch` never exits, so it has none. */
function turboTasks(all: string[]): string[] {
  const passed = afterDashes(all)
  if (passed.includes('--ui') || watchesShort(passed)) return []
  const args = all.slice(0, all.length - passed.length)
  const tasks = positional(args.filter((_, i) => !PM_VALUE_FLAGS.has(args[i - 1] ?? '')))
  return tasks.includes('watch') ? [] : tasks
}
const isCommandList = (v: unknown): v is string[] => Array.isArray(v) && v.every((c) => typeof c === 'string' && c.trim() !== '')

/** Parses `.orca/command-queue.json`. `light` entries win over `heavy`. */
export function parseQueueConfig(text: string): ParsedQueueRules {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('it is not valid JSON')
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('it must be a JSON object')
  }
  const obj = raw as Record<string, unknown>
  const words = (command: string) => command.trim().split(/\s+/)
  const rules: RepoQueueRule[] = []
  if (obj.light !== undefined) {
    if (!isCommandList(obj.light)) throw new Error('light must be a list of commands')
    const sortedLight = [...obj.light].map(words).sort((a, b) => b.length - a.length)
    for (const w of sortedLight) rules.push({ words: w, queue: null })
  }
  if (obj.heavy !== undefined) {
    if (obj.heavy === null || typeof obj.heavy !== 'object' || Array.isArray(obj.heavy)) {
      throw new Error('heavy must map a queue name to a list of commands')
    }
    const heavyPairs: RepoQueueRule[] = []
    for (const [queue, commands] of Object.entries(obj.heavy as Record<string, unknown>)) {
      if (!QUEUE_NAME.test(queue)) {
        throw new Error(`heavy has the queue name ${JSON.stringify(queue)}, which allows only letters, digits, _ and -`)
      }
      if (!isCommandList(commands)) throw new Error(`heavy.${queue} must be a list of commands`)
      for (const command of commands) heavyPairs.push({ words: words(command), queue })
    }
    heavyPairs.sort((a, b) => b.words.length - a.words.length)
    rules.push(...heavyPairs)
  }
  return { rules }
}

export function mergeQueueConfigs(...configs: (ParsedQueueRules | null | undefined)[]): ParsedQueueRules | null {
  const present = configs.filter((c): c is ParsedQueueRules => Boolean(c))
  return present.length > 0 ? { rules: present.flatMap((c) => c.rules) } : null
}

export function declaredQueue(head: string[], config: ParsedQueueRules | null): string | null | undefined {
  const rule = config?.rules.find((r) => r.words.length <= head.length && r.words.every((w, i) => head[i] === w))
  return rule === undefined ? undefined : rule.queue
}

const unquote = (word: string) => word.replace(/['"\\]/g, '')

/**
 * True when a test run names 1 or 2 files and nothing else, so it can skip the queue. A name filter still loads the
 * whole suite, and a folder, a glob or a variable can hold any number of files. The value of a flag that is not in
 * VALUE_FLAGS counts as a folder, which only costs a wait.
 */
function scoped(args: string[]): boolean {
  if (args.includes('--findRelatedTests')) return false
  const words = (` ${args.join(' ')}`.replace(REDIRECT, '').match(WORD) ?? []).map(unquote)
  const files = new Set<string>()
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!
    const before = words[i - 1]
    if (word === '--' || (word === 'run' && (before === undefined || before === '--'))) continue
    if (word.startsWith('-')) {
      if (!word.includes('=') && (VALUE_FLAGS.has(word) || DOTTED_FLAG.test(word)) && !words[i + 1]?.startsWith('-')) i += 1
      continue
    }
    if (/^\d+%?$/.test(word) && before?.startsWith('-')) continue
    const file = word.split('::')[0]!.replace(/(:\d+)+$/, '')
    if (!SOURCE_FILE.test(file) || MANY_FILES.test(file.replace(ROUTE_FOLDER, ''))) return false
    files.add(file)
  }
  return files.size === 1 || files.size === 2
}

const isShortInfo = (tool: string, args: string[]) => args.length === 1 && (args[0] === '-h' || (args[0] === '-v' && !PYTEST.has(tool)))

const neverQueued = (tool: string, args: string[]) =>
  args.some((a) => WATCH.test(a)) ||
  (!UI_STYLE_TOOLS.has(tool) && args.includes('--ui')) ||
  (WATCH_SHORT_TOOLS.has(tool) && watchesShort(args)) ||
  (tool === 'vitest' && VITEST_NO_RUN.has(args[0] ?? ''))

const taskQueue = (tasks: string[]): string | null => {
  const task = tasks.find((t) => SCRIPT.test(t) && !NEVER_EXITS.test(t))
  if (!task) return null
  return /e2e|playwright|cypress/.test(task) ? 'e2e' : 'tests'
}

function packageScriptQueue(tool: string, args: string[], config: ParsedQueueRules | null): string | null {
  const valueFlags = tool === 'npm' ? NPM_VALUE_FLAGS : PM_VALUE_FLAGS
  const nextWord = (from: number) => {
    let i = from
    while (i < args.length && (args[i]?.startsWith('-') ?? false)) {
      i += valueFlags.has(args[i] ?? '') ? 2 : 1
    }
    return i
  }
  let at = nextWord(0)
  if (tool === 'yarn' && args[at] === 'workspace') at = nextWord(at + 2)
  const isRun = args[at] === 'run' || args[at] === 'run-script'
  const nameAt = isRun ? nextWord(at + 1) : at
  const name = args[nameAt]
  if (name === undefined) return null
  const forwarded = args.slice(nameAt + 1)
  // `pnpm --filter web exec tsc`: commandHead drops only an `exec` that comes first
  if (!isRun && (name === 'exec' || name === 'dlx')) {
    return heavyQueue(commandHead(forwarded.slice(forwarded.findIndex((a) => !a.startsWith('-'))).join(' ')), config)
  }
  // These reach the script itself. npm forwards only what follows `--`.
  if (watchesShort(tool === 'npm' ? afterDashes(forwarded) : forwarded)) return null
  if (isRun ? SCRIPT.test(name) : PM_SHORT.has(name) || (tool !== 'npm' && name !== PM_INSTALL && SCRIPT.test(name))) {
    const queue = taskQueue([name])
    return queue === 'e2e' || !scoped(forwarded) ? queue : null
  }
  return !isRun && (tool === 'pnpm' || tool === 'yarn') ? heavyQueue([name, ...forwarded], config) : null
}

/**
 * Classifies a command head into a queue name (`tests`, `e2e`, or custom) or `null` when light/scoped/watch.
 */
export function heavyQueue(head: string[], config: ParsedQueueRules | null = null): string | null {
  const [tool, ...args] = head
  if (!tool) return null
  if (args.some((a) => INFO_ANYWHERE.has(a)) || isShortInfo(tool, args)) return null
  if (neverQueued(tool, args)) return null
  const declared = declaredQueue(head, config)
  if (declared !== undefined) return declared
  const tests = (heavy: boolean) => (heavy ? 'tests' : null)
  switch (tool) {
    case 'vitest':
    case 'jest':
    case 'mocha':
    case 'pytest':
    case 'py.test':
    case 'rspec':
    case 'phpunit':
    case 'pest':
      return tests(!scoped(args))
    case 'php':
      return tests((args[0] === 'artisan' && args[1] === 'test' && !scoped(args.slice(2))) || false)
    case 'node':
      return tests(args.includes('--test') && !scoped(args))
    case 'deno':
    case 'mix':
    case 'swift':
    case 'dotnet':
      return tests((args[0] === 'test' || (tool === 'dotnet' && args[0] === 'build')) && !scoped(args.slice(1)))
    case 'tsc':
      return tests(!args.some((a) => /\.[cm]?tsx?$/.test(a)))
    case 'go':
      return tests(
        GO_HEAVY.has(args[0] ?? '') &&
          !args.some((a) => a === '-run' || a.startsWith('-run=')) &&
          !positional(args.slice(1)).some((a) => !a.includes('...')),
      )
    case 'cargo': {
      const filters = args[0] === 'test' ? args.slice(1) : args[0] === 'nextest' ? args.slice(2) : []
      return tests(
        CARGO_HEAVY.has(args[0] ?? '') &&
          !args.some((a) => a === '-p' || a === '--package' || a.startsWith('--package=')) &&
          positional(filters).length === 0,
      )
    }
    case 'next':
      return tests(args[0] === 'build')
    case 'turbo':
      return taskQueue(turboTasks(args))
    case 'nx':
      return args[0] === 'run-many' ? taskQueue(args.slice(1).flatMap((a) => a.replace(/^--targets?=/, '').split(','))) : null
    case 'make':
      return taskQueue(positional(args))
    case 'playwright':
      return args[0] === 'test' ? 'e2e' : null
    case 'cypress':
      return args[0] === 'run' ? 'e2e' : null
    case 'gradle':
    case 'gradlew':
      return tests(args.some((a) => GRADLE_TASKS.has(a)) && !args.includes('--tests'))
    case 'mvn':
    case 'mvnw':
      return tests(args.some((a) => MVN_GOALS.has(a)) && !args.some((a) => a.startsWith('-Dtest')))
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun':
      return packageScriptQueue(tool, args, config)
    default:
      return null
  }
}

/** Names the queue an already-queued segment runs in, or `null`. */
export function classifyQueued(segment: string): string | null {
  const words = segment
    .replace(/^[\s(]+/, '')
    .replace(/[\s)]+$/, '')
    .split(/\s+/)
    .filter(Boolean)
  // Peel leading PowerShell `&`, env vars, or `node`
  let idx = 0
  while (idx < words.length && (words[idx] === '&' || ASSIGNMENT.test(words[idx] ?? ''))) idx += 1
  const first = (words[idx] ?? '').replace(/^["']|["']$/g, '')
  let restStart = -1
  if (/^(?:.*[/\\])?node(?:\.exe)?$/i.test(first) && QUEUE_BIN_TOKEN.test((words[idx + 1] ?? '').replace(/^["']|["']$/g, ''))) {
    if (words[idx + 2] === 'run') restStart = idx + 3
  } else if (QUEUE_BIN_TOKEN.test(first) && words[idx + 1] === 'run') {
    restStart = idx + 2
  }
  if (restStart < 0) return null
  const flag = words.slice(restStart).find((t) => t.startsWith('--queue='))
  return flag ? flag.slice('--queue='.length) : 'default'
}

const SHELL = /^(?:ba|z|da)?sh$|^pwsh$|^powershell$/i
const bodiesOf = (segment: string) => (SHELL.test(commandHead(segment)[0] ?? '') ? shellBodies(segment) : [])

export type HeavyMatch = { segment: string; queue: string; index: number }

/** Finds the first unqueued heavy segment in a shell command. */
export function findUnqueuedHeavy(command: string, config: ParsedQueueRules | null = null): HeavyMatch | null {
  const segs = commandSegments(command)
  for (const [index, segment] of segs.entries()) {
    if (classifyQueued(segment)) continue
    const queue = heavyQueue(commandHead(segment), config)
    if (queue) return { segment, queue, index }
    for (const body of bodiesOf(segment)) {
      const inner = findUnqueuedHeavy(body, config)
      if (inner) return { ...inner, index }
    }
  }
  return null
}

const normalized = (text: string) => text.replace(REDIRECT, '').replace(/\s+/g, ' ').trim()

const SETUP_ONLY_TOOLS = new Set(['cd', 'Set-Location', 'pushd', 'popd', 'export', 'set', 'unset', 'source', '.'])

function stripOuterShellWrappers(raw: string): string {
  let s = raw.trim()
  const hq = /^(?:&\s+)?(?:'[^']*'|[^ ]*?)command-queue(?:\.cmd)?\s+run\b[\s\S]*?\s--\s+([\s\S]+)$/.exec(s)
  if (hq?.[1]) s = hq[1].trim()
  for (let i = 0; i < 2; i += 1) {
    const sh = /^(?:(?:ba|z|da)?sh|pwsh(?:\.exe)?|powershell(?:\.exe)?)\s+(?:-[a-z]*c|-Command)\s+([\s\S]+)$/i.exec(s)
    if (!sh?.[1]) break
    const body = sh[1].trim()
    s =
      (body.startsWith("'") && body.endsWith("'")) || (body.startsWith('"') && body.endsWith('"'))
        ? body.slice(1, -1).trim()
        : body
  }
  return s
}

function cleanMatchedSegment(segment: string): string {
  let s = normalized(segment)
    .replace(/^[\s({!]+/, '')
    .replace(/[\s)}]+$/, '')
    .trim()
  // Strip leading inline env assignments (e.g. RUN=1 NODE_ENV=test npm run check)
  while (/^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+/.test(s)) {
    s = s.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+/, '')
  }
  return s.trim()
}

/**
 * Extracts the exact command segment that matched the queue lane (stripping wrappers,
 * unrelated chained steps like `cd ... &&` or `&& echo done`, inline env vars, and redirects).
 */
export function extractMatchingCommand(
  raw: string | null | undefined,
  config: ParsedQueueRules | null = null,
  preferredQueue?: string | null,
): string | null {
  if (!raw?.trim()) return null
  const unwrapped = stripOuterShellWrappers(raw)
  if (!unwrapped) return null

  const findInBody = (body: string): { preferred: string | null; any: string | null; fallback: string | null } => {
    const segs = commandSegments(body)
    let anyMatch: string | null = null
    let fallback: string | null = null

    for (const seg of segs) {
      if (classifyQueued(seg)) continue
      const head = commandHead(seg)
      const q = heavyQueue(head, config)
      if (q) {
        const cleaned = cleanMatchedSegment(seg)
        if (cleaned) {
          if (preferredQueue && q === preferredQueue) {
            return { preferred: cleaned, any: cleaned, fallback }
          }
          if (!anyMatch) anyMatch = cleaned
        }
        continue
      }
      for (const inner of bodiesOf(seg)) {
        const res = findInBody(inner)
        if (res.preferred) return res
        if (!anyMatch && res.any) anyMatch = res.any
        if (!fallback && res.fallback) fallback = res.fallback
      }
      if (!fallback && head[0] && !SETUP_ONLY_TOOLS.has(head[0])) {
        const cleaned = cleanMatchedSegment(seg)
        if (cleaned) fallback = cleaned
      }
    }
    return { preferred: null, any: anyMatch, fallback }
  }

  const found = findInBody(unwrapped)
  return found.preferred ?? found.any ?? found.fallback ?? cleanMatchedSegment(unwrapped)
}

/** Duplicate key: segments up to and including the heavy command, ignoring trailing pipes/redirects. */
export function dupeKey(command: string, config: ParsedQueueRules | null = null): string {
  const segs = commandSegments(command)
  const heavy = findUnqueuedHeavy(command, config)
  if (!heavy) return normalized(command)
  const last = segs[heavy.index] ?? ''
  const body = bodiesOf(last).find((b) => findUnqueuedHeavy(b, config))
  const head = body && !heavyQueue(commandHead(last), config) ? dupeKey(body, config) : normalized(last)
  return [...segs.slice(0, heavy.index).map(normalized), head].join(' && ')
}

export const hasQueued = (command: string): boolean => commandSegments(command).some((s) => classifyQueued(s) !== null)

/** Wraps a command in the queued CLI form for POSIX or Windows PowerShell. */
export function queuedForm(command: string, queue: string, launcherPath: string, opts?: { powershell?: boolean }): string {
  if (opts?.powershell) {
    const escaped = command.replaceAll("'", "''")
    return `& "${launcherPath}" run --queue=${queue} -- pwsh -NoProfile -Command '${escaped}'`
  }
  const bin = /[\s'"$`]/.test(launcherPath) ? shellQuote(launcherPath) : launcherPath
  return `${bin} run --queue=${queue} -- bash -c ${shellQuote(command)}`
}

export type TriageResult = { pass: true } | { deny: string } | { host: true }

export function triage(
  command: unknown,
  background: boolean | undefined,
  env: Record<string, string | undefined>,
  config: ParsedQueueRules | null = null,
): TriageResult {
  if (typeof command !== 'string' || bypassed(command, env)) return { pass: true }
  const waiting = waitLoopReason(command, background, BYPASS_HINT)
  if (waiting) return { deny: waiting }
  return findUnqueuedHeavy(command, config) || hasQueued(command) ? { host: true } : { pass: true }
}

const READ_ONLY_SUBCOMMANDS = new Set(['status', 'stop', 'move', 'doctor', 'config'])
const UNWRAPPED = /^(?:ba)?sh$/
const PLAIN_WORD = /^[\w@%+=:,./-]+$/
const unquoted = (text: string) => text.replaceAll('\\\n', '').replaceAll("$'", "'").replaceAll('$"', '"').replace(/['"\\]/g, '')

function callsQueueRun(segment: string): boolean {
  const head = commandHead(unquoted(segment))
  if (head[0] === 'node' && head.some((t, i) => i > 0 && QUEUE_BIN_TOKEN.test(t) && !READ_ONLY_SUBCOMMANDS.has(head[i + 1] ?? ''))) {
    return true
  }
  return QUEUE_BIN_TOKEN.test(head[0] ?? '') && !READ_ONLY_SUBCOMMANDS.has(head[1] ?? '')
}

function typesQueued(command: string): boolean {
  try {
    return codeTexts(command).some((text) => segments(text, true).some(callsQueueRun))
  } catch {
    return /command-queue|queue\.mjs/.test(unquoted(command))
  }
}

function queuedArgv(text: string): string[] | null {
  const words = shellWords(text)
  if (!words) return null
  let idx = 0
  if (words[idx] === '&') idx += 1
  const sep = words.indexOf('--', idx)
  if (sep < 0) return null
  const isNodeForm = words[idx] === 'node' && QUEUE_BIN_TOKEN.test(words[idx + 1] ?? '') && words[idx + 2] === 'run' && sep > idx + 2
  const isBinForm = QUEUE_BIN_TOKEN.test(words[idx] ?? '') && words[idx + 1] === 'run' && sep > idx + 1
  return isNodeForm || isBinForm ? words.slice(sep + 1) : null
}

/** Unwraps an explicitly typed queued call so callers can inspect the inner command. */
export function typedQueued(command: string): null | { body: string } | { error: string } {
  if (!typesQueued(command)) return null
  const argv = queuedArgv(command)
  if (!argv || argv.length === 0) return { error: 'it is not a single plain queue run call with -- before the command' }
  const first = argv[0] ?? ''
  const shell = first.slice(Math.max(first.lastIndexOf('/'), first.lastIndexOf('\\')) + 1)
  if (UNWRAPPED.test(shell)) {
    if (argv.length !== 3 || argv[1] !== '-c') return { error: `${first} does not run a single -c script` }
    const body = argv[2] ?? ''
    return typesQueued(body) ? { error: 'it nests another queue run call inside' } : { body }
  }
  const body = argv.map((w, i) => (PLAIN_WORD.test(w) && !(i === 0 && w.includes('=')) ? w : shellQuote(w))).join(' ')
  return typesQueued(body) ? { error: 'it nests another queue run call inside' } : { body }
}
