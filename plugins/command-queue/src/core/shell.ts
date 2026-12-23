/**
 * Shell tokenizer and segment splitter for command classification.
 * Pure TypeScript with no Node built-ins.
 */

const SEPARATORS = new Set([';', '|', '&', '\n'])
const WORD_START = /[\s;&|()]/
const MAX_DEPTH = 64
/** Stands for the output of a command substitution, so a reader still sees that a word was there. */
const SUBSTITUTED = '$_'

/**
 * Strips single-quoted strings, double-quoted strings, `$'...'`, escapes, comments,
 * and heredoc bodies so structural detectors only inspect shell code.
 */
export function codeOnly(command: string): string {
  let out = ''
  const n = command.length
  const heredocs: string[] = []
  let i = 0
  while (i < n) {
    const ch = command[i]
    if (ch === '\\') {
      out += '  '
      i += 2
    } else if (ch === "'" || (ch === '$' && command[i + 1] === "'")) {
      let j = command.indexOf("'", i) + 1
      while (j < n && command[j] !== "'") j += ch === '$' && command[j] === '\\' ? 2 : 1
      out += ' '
      i = Math.min(j + 1, n)
    } else if (ch === '"') {
      let j = i + 1
      while (j < n && command[j] !== '"') j += command[j] === '\\' ? 2 : 1
      out += ' '
      i = Math.min(j + 1, n)
    } else if (ch === '#' && (i === 0 || WORD_START.test(command[i - 1] ?? ''))) {
      while (i < n && command[i] !== '\n') i += 1
    } else if (command.startsWith('<<', i) && command[i + 2] !== '<') {
      const m = /^<<-?[ \t]*((?:[^\s;&|<>()]|'[^']*'|"[^"]*")+)/.exec(command.slice(i, i + 4096))
      if (m?.[1]) heredocs.push(m[1].replace(/['"\\]/g, ''))
      out += ' '
      i += m ? m[0].length : 2
    } else if (ch === '\n' && heredocs.length > 0) {
      out += '\n'
      i += 1
      for (const tag of heredocs.splice(0)) {
        let end = i
        while (end < n) {
          const eol = command.indexOf('\n', end)
          const line = command.slice(end, eol < 0 ? n : eol)
          if (line.replace(/^\t+/, '') === tag) break
          end = eol < 0 ? n : eol + 1
        }
        i = Math.min(command.indexOf('\n', end) + 1 || n, n)
      }
    } else {
      out += ch
      i += 1
    }
  }
  return out
}

/**
 * Splits shell text on top-level separators (`;`, `|`, `||`, `&`, `&&`, `\n`),
 * respecting quotes, escapes, and nested parentheses.
 */
export function segments(command: string, keepQuotes = false): string[] {
  const out: string[] = []
  let start = 0
  let quote: '' | "'" | '"' = ''
  let depth = 0
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '(') {
      depth += 1
      continue
    }
    if (ch === ')' && depth > 0) {
      depth -= 1
      continue
    }
    // Preserve redirections like `2>&1` or `&>out`.
    if (ch === '&' && (command[i - 1] === '>' || command[i + 1] === '>')) continue
    // PowerShell call operator `& "path/to/cmd"` at segment start is not a background separator.
    if (ch === '&' && command.slice(start, i).trim() === '') continue
    if (depth === 0 && SEPARATORS.has(ch)) {
      const piece = command.slice(start, i).trim()
      if (piece) out.push(keepQuotes ? piece : piece)
      if ((ch === '&' || ch === '|') && command[i + 1] === ch) i += 1
      start = i + 1
    }
  }
  const tail = command.slice(start).trim()
  if (tail) out.push(tail)
  return out
}

/**
 * Returns the command's code and every command substitution (`$(...)` or backticks) it runs.
 * Single-quoted strings and quoted-delimiter heredocs remain inert.
 */
export function codeTexts(command: string): string[] {
  const texts: string[] = []
  const n = command.length

  const quoted = (i: number, stop: number | null, depth: number): [number, string] => {
    let out = ''
    while (i < (stop ?? n) && (stop !== null || command[i] !== '"')) {
      if (command[i] === '\\') {
        out += command.slice(i, i + 2)
        i += 2
      } else if (command[i] === '`') {
        i = code(i + 1, '`', depth + 1)
        out += SUBSTITUTED
      } else if (command.startsWith('$(', i)) {
        i = code(i + 2, ')', depth + 1)
        out += SUBSTITUTED
      } else {
        out += command[i++]
      }
    }
    return [i, out]
  }

  const code = (i: number, end: string | undefined, depth: number): number => {
    if (depth > MAX_DEPTH) throw new RangeError('command substitutions nest too deep to read')
    let out = ''
    const heredocs: { tag: string; live: boolean }[] = []
    while (i < n && command[i] !== end) {
      const ch = command[i]
      if (ch === '\\') {
        out += command.slice(i, i + 2)
        i += 2
      } else if (ch === "'" || (ch === '$' && command[i + 1] === "'")) {
        let j = command.indexOf("'", i) + 1
        while (j < n && command[j] !== "'") j += ch === '$' && command[j] === '\\' ? 2 : 1
        out += command.slice(i, Math.min(j + 1, n))
        i = Math.min(j + 1, n)
      } else if (ch === '"') {
        const [at, text] = quoted(i + 1, null, depth)
        out += `"${text}"`
        i = at + 1
      } else if (ch === '`') {
        i = code(i + 1, '`', depth + 1)
        out += SUBSTITUTED
      } else if (command.startsWith('$(', i)) {
        i = code(i + 2, ')', depth + 1)
        out += SUBSTITUTED
      } else if (ch === '(') {
        i = code(i + 1, ')', depth + 1)
        out += ';'
      } else if (ch === '#' && (i === 0 || WORD_START.test(command[i - 1] ?? ''))) {
        while (i < n && command[i] !== '\n') i += 1
      } else if (command.startsWith('<<', i) && command[i + 2] !== '<') {
        const m = /^<<-?[ \t]*((?:[^\s;&|<>()]|'[^']*'|"[^"]*")+)/.exec(command.slice(i, i + 4096))
        if (m?.[1]) heredocs.push({ tag: m[1].replace(/['"\\]/g, ''), live: !/['"\\]/.test(m[1]) })
        const len = m ? m[0].length : 2
        out += command.slice(i, i + len)
        i += len
      } else if (ch === '\n' && heredocs.length > 0) {
        out += ch
        i += 1
        for (const { tag, live } of heredocs.splice(0)) {
          let endIdx = i
          while (endIdx < n) {
            const eol = command.indexOf('\n', endIdx)
            const line = command.slice(endIdx, eol < 0 ? n : eol)
            if (line.replace(/^\t+/, '') === tag) break
            endIdx = eol < 0 ? n : eol + 1
          }
          if (live) quoted(i, endIdx, depth)
          i = Math.min(command.indexOf('\n', endIdx) + 1 || n, n)
        }
      } else {
        out += command[i++]
      }
    }
    texts.push(out)
    return i + 1
  }

  code(0, undefined, 0)
  return texts
}

/** Splits a command and its substitutions into individual command segments. */
export function commandSegments(command: string): string[] {
  try {
    return codeTexts(command).flatMap((text) => segments(text))
  } catch {
    return segments(command)
  }
}

const DQ_ESCAPES = new Set(['"', '\\', '$', '`'])
const OPERATOR = new Set([';', '&', '|', '<', '>', '(', ')', '\n', '$', '`'])

/**
 * Parses a single plain shell command into its literal argv words.
 * Returns null if the text contains shell operators, expansions, or malformed quotes.
 */
export function shellWords(text: string): string[] | null {
  const words: string[] = []
  let word: string | null = null
  const add = (s: string) => {
    word = (word ?? '') + s
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t') {
      if (word !== null) words.push(word)
      word = null
    } else if (ch === '\\') {
      if (i + 1 >= text.length) return null
      if (text[i + 1] !== '\n') add(text[i + 1] ?? '')
      i += 1
    } else if (ch === "'") {
      const end = text.indexOf("'", i + 1)
      if (end < 0) return null
      add(text.slice(i + 1, end))
      i = end
    } else if (ch === '"') {
      add('')
      for (i += 1; text[i] !== '"'; i += 1) {
        if (i >= text.length || text[i] === '$' || text[i] === '`') return null
        if (text[i] === '\\' && (DQ_ESCAPES.has(text[i + 1] ?? '') || text[i + 1] === '\n')) {
          i += 1
          if (text[i] !== '\n') add(text[i] ?? '')
        } else {
          add(text[i] ?? '')
        }
      }
    } else if (OPERATOR.has(ch) || (ch === '#' && word === null) || (ch === '~' && (word === null || /[=:]$/.test(word)))) {
      return null
    } else {
      add(ch)
    }
  }
  if (word !== null) words.push(word)
  return words
}

/** Extracts quoted bodies passed to `sh -c '...'`, `bash -lc "..."`, or `pwsh -Command "..."`. */
export function shellBodies(command: string): string[] {
  const bodies: string[] = []
  const re = /(?:^|[\s;&|(])(?:(?:\/[\w./-]+)?(?:ba|z|da)?sh|pwsh|powershell(?:\.exe)?)\s+(?:-[a-zA-Z]*c|-[Cc]ommand)\s+('(?:[^']*)'|"(?:\\[\s\S]|[^"\\])*")/g
  for (const m of command.matchAll(re)) {
    const raw = m[1]
    if (!raw) continue
    if (raw.startsWith("'")) bodies.push(raw.slice(1, -1))
    else bodies.push(raw.slice(1, -1).replace(/\\(["\\$`])/g, '$1'))
  }
  return bodies
}

/** Single-quotes a string safely for POSIX shells (`bash -c`). */
export const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`

/** Double-quotes a string safely for PowerShell / Windows cmd display. */
export const winQuote = (text: string): string => `"${text.replaceAll('"', '""')}"`
