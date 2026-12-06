import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

test('shows each probe result after Run probe', async () => {
  const host = mockHost({
    requests: {
      'cli.probe': () => ({
        path: '/usr/bin', node: '22.0.0', electron: null,
        results: [{ cmd: 'gh api x', ms: 5, ok: true, bytes: 2, topKeys: [] }],
      }),
    },
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Run probe' })
  assert.ok(view.find({ text: 'ok 5 ms 2 B: gh api x' }))
  assert.deepEqual(view.errors, [])
})
