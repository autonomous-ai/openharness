import assert from 'node:assert/strict'
import { test } from 'node:test'
import { returnsLabel } from '../src/returns.js'

test('the returns label has the order and our address', () => {
  assert.equal(returnsLabel('DM-5120'), 'RETURN DM-5120\nDunlinmere\nUnit 4\nTannery Yard\nKendal')
})
