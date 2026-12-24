import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { mergeWorkspaceRows, readPairedWorkspaces, type WorkspaceInfo } from '../src/core/workspaces.ts'

describe('workspaces of paired Orca servers', () => {
  let tmp = ''
  const prev = process.env.ORCA_CMD
  beforeEach(() => {
    tmp = mkdtempSync(join(os.tmpdir(), 'cq-paired-'))
    process.env.ORCA_CMD = join(tmp, 'orca')
  })
  afterEach(() => {
    if (prev === undefined) delete process.env.ORCA_CMD
    else process.env.ORCA_CMD = prev
    rmSync(tmp, { recursive: true, force: true })
  })
  /** The answer for each command line that has the key in it. */
  const orca = (answers: Record<string, object>) => {
    const cases = Object.entries(answers).map(([key, answer], i) => {
      writeFileSync(join(tmp, `${i}.json`), JSON.stringify(answer))
      return `*"${key}"*) cat "${tmp}/${i}.json";;`
    })
    writeFileSync(join(tmp, 'orca'), `#!/bin/sh\ncase "$*" in\n${cases.join('\n')}\nesac\n`)
    chmodSync(join(tmp, 'orca'), 0o755)
  }

  it('lists the workspaces of each server, and reports one that does not answer by itself', async () => {
    orca({
      'environment list': { ok: true, result: { environments: [{ id: 'e1', name: 'web' }, { id: 'e2', name: 'off' }] } },
      '--environment e1': {
        ok: true,
        result: {
          worktrees: [
            { worktreeId: 'r::/work', repo: 'shop', path: '/work', branch: 'refs/heads/main', displayName: 'main', preview: 'x'.repeat(2 * 1024 * 1024) },
            { worktreeId: 'r::/work/a', repo: 'shop', path: '/work/a', branch: 'refs/heads/feat/a', displayName: 'a' },
            { worktreeId: 'r::/work/old', repo: 'shop', path: '/work/old', displayName: 'old', isArchived: true },
          ],
        },
      },
      '--environment e2': { ok: false, error: { message: 'could not connect' } },
    })
    const seen: Record<string, [WorkspaceInfo[] | null, string | null]> = {}
    const servers = await readPairedWorkspaces(tmp, (server, rows, error) => (seen[server.name] = [rows, error]))
    assert.deepEqual(servers.map((s) => s.id), ['e1', 'e2'])
    assert.deepEqual(seen, {
      web: [
        [
          { id: 'r::/work', name: 'shop main', project: 'shop', path: '/work', branch: 'main', hostId: 'runtime:e1' },
          { id: 'r::/work/a', name: 'a', project: 'shop', path: '/work/a', branch: 'feat/a', hostId: 'runtime:e1' },
        ],
        null,
      ],
      off: [null, 'could not connect'],
    })
  })

  it('lists a workspace once, whatever lists and servers have it', () => {
    const row = (id: string, hostId: string, path = '/work'): WorkspaceInfo => ({ id, name: id, project: null, path, branch: null, hostId })
    const merged = (own: WorkspaceInfo[], paired: WorkspaceInfo[]) => mergeWorkspaceRows(own, paired).map((w) => [w.id, w.hostId])
    assert.deepEqual(merged([row('other', 'runtime:e1')], [row('a', 'runtime:e1')]), [['a', 'runtime:e1']], 'another id')
    assert.deepEqual(merged([row('a', 'runtime:')], [row('a', 'runtime:e1')]), [['a', 'runtime:e1']], 'the same id')
    assert.deepEqual(merged([], [row('a', 'runtime:e1'), row('a', 'runtime:e2')]), [['a', 'runtime:e1']], 'one server saved twice')
    assert.deepEqual(merged([row('a', 'local')], [row('a', 'runtime:e1')]), [['a', 'local']], 'this computer saved as a server')
    assert.deepEqual(merged([row('b', 'local')], [row('a', 'runtime:e1')]), [['b', 'local'], ['a', 'runtime:e1']], 'the same folder on two hosts')
  })

  it('gives the reason when Orca has no answer at all', async () => {
    writeFileSync(join(tmp, 'orca'), '#!/bin/sh\necho "Orca is not running" >&2\necho "  at main.js:1" >&2\nexit 1\n')
    chmodSync(join(tmp, 'orca'), 0o755)
    await assert.rejects(readPairedWorkspaces(tmp, () => assert.fail()), { message: 'Orca is not running' })
  })
})
