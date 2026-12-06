import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

test('shows each probe result after Run probe', async () => {
  const host = mockHost({
    requests: {
      'cli.probe': () => ({
        path: '/usr/bin', node: '22.0.0', electron: null,
        results: [{ cmd: 'gh api x', ms: 5, ok: true, bytes: 2, topKeys: [] }],
        fallbacks: [{ cmd: '/opt/homebrew/bin/gh api rate_limit', ms: 1, ok: false, bytes: 0, topKeys: [], code: 'ENOENT', error: 'spawn ENOENT' }],
      }),
    },
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Run probe' })
  assert.ok(view.find({ text: 'ok 5 ms 2 B: gh api x' }))
  assert.ok(view.find({ text: 'fallback FAIL 1 ms 0 B: /opt/homebrew/bin/gh api rate_limit code ENOENT (spawn ENOENT)' }))
  assert.deepEqual(view.errors, [])
})
