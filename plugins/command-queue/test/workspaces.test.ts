import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { findWorkspace, type WorkspaceInfo, workspaceHostId } from '../src/core/workspaces.ts'

const row = (id: string, hostId: string, path: string): WorkspaceInfo => ({ id, name: id, project: null, path, branch: null, hostId })

describe('the workspace of a task', () => {
  it('does not take a workspace without a host for one on this computer, unless its folder is here', () => {
    const here = (path: string) => path === '/Users/me/app'
    assert.equal(workspaceHostId(null, '/Users/me/app', here), 'local')
    assert.equal(workspaceHostId(null, '/workspace/app', here), 'runtime:')
    assert.equal(workspaceHostId('runtime:a', '/workspace/app', here), 'runtime:a')
    assert.equal(workspaceHostId('box', '/srv', here), 'ssh:box')
    assert.equal(workspaceHostId('local', '/gone', here), 'local')
  })

  it('finds the deepest folder on the own host, and reads the folder that a wrapped command names', () => {
    const rows = [row('root', 'ssh:pod', '/work'), row('deep', 'ssh:pod', '/work/trees/a'), row('mac', 'local', '/work/trees/a')]
    assert.equal(findWorkspace(rows, 'ssh:pod', '/work/trees/a/src')?.id, 'deep')
    assert.equal(findWorkspace(rows, 'ssh:pod', '/work/other')?.id, 'root')
    assert.equal(findWorkspace(rows, 'ssh:pod', '/tmp', { command: "bash -c 'cd /work/trees/a && npm test'" })?.id, 'deep')
    assert.equal(findWorkspace(rows, 'local', '/work/trees/a')?.id, 'mac')
  })

  it('matches a paired server by the id that Orca gave the task, and never guesses between two servers', () => {
    const rows = [row('a', 'runtime:1', '/work/trees/a'), row('r1', 'runtime:1', '/work'), row('r2', 'runtime:2', '/work')]
    const find = (cwd: string, workspaceId?: string, host = 'ssh:pod') => findWorkspace(rows, host, cwd, { workspaceId })?.id ?? null
    assert.equal(find('/tmp', 'repo::/work/trees/a'), 'a')
    assert.equal(find('/tmp', 'repo::/work'), null)
    assert.equal(find('/work/trees/a'), null)
    assert.equal(find('/tmp', 'repo::/work/trees/a', 'local'), null)
  })
})
