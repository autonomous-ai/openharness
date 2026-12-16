import assert from 'node:assert/strict'
import { test } from 'node:test'
import { feeText } from '../src/membership.js'

test('shows the life fee', () => {
  assert.equal(feeText('life'), '£400')
})

test('refuses a membership it does not know', () => {
  assert.throws(() => feeText('patron'))
})
