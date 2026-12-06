// Copies contract.md into the worker's prompt and skill/, then bundles the panel and worker into <outdir>.
// `orca` stays external: the host supplies it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

const SKILL_HEAD = `---
name: run-epic
description: Runs one epic as its orchestrator under the Session Activity contract, so the panel can follow every ticket. Use when asked to "run epic <id or link>" or to orchestrate a GitHub epic's sub-issues with Orca lanes.
---

`

/** contract.md is the source; src/worker/contract-copy.ts and skill/run-epic/SKILL.md are its copies (contract.test.ts fails when they differ). */
export function writeCopies() {
  const contract = readFileSync('contract.md', 'utf8')
  const skill = SKILL_HEAD + contract
  writeFileSync(
    'src/worker/contract-copy.ts',
    `// Written by scripts/build.mjs from contract.md. Do not edit.\nexport const CONTRACT = ${JSON.stringify(contract)}\nexport const SKILL_MD = ${JSON.stringify(skill)}\n`
  )
  mkdirSync('skill/run-epic', { recursive: true })
  writeFileSync('skill/run-epic/SKILL.md', skill)
}

export const buildTo = (outdir) =>
  build({
    entryPoints: { panel: 'src/panel.tsx', worker: 'src/worker.ts', 'panel.check': 'src/panel.check.ts' },
    outdir,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    jsx: 'automatic',
    external: ['orca', 'orca/*', 'node:*'],
    logLevel: 'warning'
  })

if (process.argv[1].endsWith('build.mjs')) {
  writeCopies()
  await buildTo(process.argv[2] ?? 'dist')
}
