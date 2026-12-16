import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkFreeze } from '../src/rules.js'
import { member } from './helpers.js'

test('an active member may freeze a week', () => {
  assert.deepEqual(checkFreeze(member(), 1), { ok: true })
})

test('only an active membership can be frozen', () => {
  assert.equal(checkFreeze(member({ status: 'cancelled' }), 1).ok, false)
})

test('a freeze is whole weeks, at least one', () => {
  for (const weeks of [0, -1, 1.5]) assert.equal(checkFreeze(member(), weeks).ok, false, String(weeks))
})
