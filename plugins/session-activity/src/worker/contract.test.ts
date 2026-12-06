import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { CONTRACT, SKILL_MD } from './contract-copy'

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

// `npm run build` writes both copies from contract.md; this fails when one was edited by hand or not rebuilt.
test('the prompt and the run-epic skill carry contract.md word for word', () => {
  const contract = read('contract.md')
  assert.equal(CONTRACT, contract)
  const skill = read('skill/run-epic/SKILL.md')
  assert.ok(skill.startsWith('---\nname: run-epic\n'))
  assert.equal(skill.slice(skill.indexOf('\n---\n\n') + 6), contract)
  assert.equal(SKILL_MD, skill)
})
