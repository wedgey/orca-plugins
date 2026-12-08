import { assert, test } from 'orca/testing'
import { labelOf } from './label'

test('a ticket or epic is named #n on GitHub and by its key on Jira', () => {
  assert.equal(labelOf('wedgey/orca-plugins#1107'), '#1107')
  assert.equal(labelOf('SHOP-41'), 'SHOP-41')
})
