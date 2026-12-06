#!/usr/bin/env node
/**
 * Builds `dist/cli.mjs` as a zero-dependency single-file ES module using TypeScript's
 * compiler API (already in devDependencies) so the CLI runs on any Node 18+ host locally
 * or over SSH without copying `src/` or `node_modules/`.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ENTRY = join(ROOT, 'src', 'cli', 'main.ts')
const OUT = join(ROOT, 'dist', 'cli.mjs')

const visited = new Set()
const ordered = []

function visit(file) {
  const abs = resolve(file)
  if (visited.has(abs)) return
  visited.add(abs)
  const src = readFileSync(abs, 'utf8')
  const sf = ts.createSourceFile(abs, src, ts.ScriptTarget.ES2023, true, ts.ScriptKind.TS)
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text
      if (spec.startsWith('.')) {
        visit(resolve(dirname(abs), spec))
      }
    }
  }
  ordered.push({ abs, src })
}

visit(ENTRY)

// Collect node:* imports and transpile each module into an isolated scope inside one self-contained ESM file.
const nodeImports = new Map()
const moduleChunks = []

const modId = (abs) =>
  abs
    .slice(ROOT.length + 1)
    .replace(/[^A-Za-z0-9_]/g, '_')

for (const { abs, src } of ordered) {
  const sf = ts.createSourceFile(abs, src, ts.ScriptTarget.ES2023, true, ts.ScriptKind.TS)
  const rewritten = []
  const exportsList = []
  const localBindings = []

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      if (stmt.importClause?.isTypeOnly) continue
      const spec = stmt.moduleSpecifier.text
      if (spec.startsWith('node:')) {
        let bucket = nodeImports.get(spec)
        if (!bucket) {
          bucket = { def: null, named: new Map() }
          nodeImports.set(spec, bucket)
        }
        const clause = stmt.importClause
        if (clause?.name) {
          const alias = `__n_${spec.slice(5).replace(/\W/g, '_')}_default`
          bucket.def = alias
          localBindings.push(`const ${clause.name.text} = ${alias};`)
        }
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) continue
            const orig = (el.propertyName ?? el.name).text
            const local = el.name.text
            const alias = `__n_${spec.slice(5).replace(/\W/g, '_')}_${orig}`
            bucket.named.set(orig, alias)
            localBindings.push(`const ${local} = ${alias};`)
          }
        }
      } else if (spec.startsWith('.')) {
        const depId = modId(resolve(dirname(abs), spec))
        const clause = stmt.importClause
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          const pairs = clause.namedBindings.elements
            .filter((el) => !el.isTypeOnly)
            .map((el) => {
              const orig = (el.propertyName ?? el.name).text
              const local = el.name.text
              return orig === local ? local : `${orig}: ${local}`
            })
          if (pairs.length > 0) localBindings.push(`const { ${pairs.join(', ')} } = __m_${depId};`)
        }
      }
      continue
    }

    // Track exported declarations
    const text = src.slice(stmt.getStart(sf), stmt.getEnd())
    const isExported = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    if (isExported) {
      if (ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) continue
      if (ts.isFunctionDeclaration(stmt) && stmt.name) exportsList.push(stmt.name.text)
      else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) exportsList.push(decl.name.text)
        }
      }
      rewritten.push(text.replace(/^export\s+/, ''))
    } else if (!ts.isTypeAliasDeclaration(stmt) && !ts.isInterfaceDeclaration(stmt)) {
      rewritten.push(text)
    }
  }

  const js = ts
    .transpileModule(rewritten.join('\n\n'), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
      },
    })
    .outputText.replace(/^\s*export\s*\{\s*\};\s*$/gm, '')

  const id = modId(abs)
  const body = [...localBindings, js, `return { ${exportsList.join(', ')} };`].join('\n')
  moduleChunks.push(`const __m_${id} = (() => {\n${body}\n})();`)
}

const importLines = []
for (const [spec, bucket] of nodeImports) {
  const parts = []
  if (bucket.def) parts.push(bucket.def)
  if (bucket.named.size > 0) {
    const named = [...bucket.named.entries()].map(([orig, alias]) => `${orig} as ${alias}`).join(', ')
    parts.push(`{ ${named} }`)
  }
  if (parts.length > 0) importLines.push(`import ${parts.join(', ')} from ${JSON.stringify(spec)};`)
}

const output = [
  '#!/usr/bin/env node',
  '// Generated by scripts/build-cli.mjs -- self-contained Command Queue CLI.',
  ...importLines,
  '',
  ...moduleChunks,
  '',
].join('\n')

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, output, 'utf8')
console.log(`Built ${OUT} (${Buffer.byteLength(output)} bytes, ${ordered.length} modules)`)
