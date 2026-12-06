// Fails when the committed dist/ differs from a fresh build of src/.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTo } from './build.mjs'

const tmp = mkdtempSync(join(tmpdir(), 'dist-'))
try {
  await buildTo(tmp)
  const diff = spawnSync('diff', ['-r', 'dist', tmp], { stdio: 'inherit' })
  if (diff.status !== 0) {
    console.error('dist/ is stale: run `npm run build` and commit dist/')
    process.exitCode = 1
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
