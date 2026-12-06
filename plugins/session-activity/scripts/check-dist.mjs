// Fails when the committed dist/ differs from a fresh build of src/.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTo } from './build.mjs'

const tmp = mkdtempSync(join(tmpdir(), 'dist-'))
try {
  await buildTo(tmp)
  execFileSync('diff', ['-r', 'dist', tmp], { stdio: 'inherit' })
} catch {
  console.error('dist/ is stale: run `npm run build` and commit dist/')
  process.exit(1)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
