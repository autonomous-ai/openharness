import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildReturn } from '../src/build-return.js'

test("October's batches make a return with every batch and the contact's details", () => {
  const built = buildReturn({ period: '2026-10', contact: 'jonah', rounding: 'line' })
  assert.equal(built.lines.length, 4)
  assert.deepEqual(built.contact, { name: 'Jonah Pell', phone: '01632 960552' })
  assert.equal(built.duty_account, 'KQ-BSB-20417')
  assert.equal(built.total_due, Math.round(built.lines.reduce((sum, line) => sum + line.duty, 0) * 100) / 100)
})

test('a spoilt batch is claimed only from data/spoilt.json', () => {
  assert.throws(() => buildReturn({ period: '2026-10', contact: 'jonah', rounding: 'line', spoilt: ['B-0001'] }), /no poured-away batch/)
})

test('an unknown contact is refused', () => {
  assert.throws(() => buildReturn({ period: '2026-10', contact: 'ade', rounding: 'line' }), /no contact "ade"/)
})
