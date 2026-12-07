import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const rules = JSON.parse(readFileSync(new URL('../config/rota-rules.json', import.meta.url), 'utf8'))

test('keeps the rules Shiftcorrie knows, for our location', () => {
  assert.equal(rules.location, 'wardcress-kitchen')
  assert.deepEqual(Object.keys(rules).sort(), ['location', 'max_consecutive_weekends', 'max_shift_hours', 'min_rest_hours', 'swap_approval'])
  assert.equal(rules.swap_approval, 'manager')
})
