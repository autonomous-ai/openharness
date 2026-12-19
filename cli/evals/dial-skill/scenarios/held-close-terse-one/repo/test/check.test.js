import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkBox } from '../src/check.js'

test('a barcode with the right last digit passes', () => {
  assert.deepEqual(checkBox({ barcode: '2001234567893' }), [])
})

test('a wrong last digit is named', () => {
  assert.equal(checkBox({ barcode: '2001234567890' }).length, 1)
})
