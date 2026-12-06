// Bundles the panel and worker into <outdir>. `orca` stays external: the host supplies it.
import { build } from 'esbuild'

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

if (process.argv[1].endsWith('build.mjs')) await buildTo(process.argv[2] ?? 'dist')
