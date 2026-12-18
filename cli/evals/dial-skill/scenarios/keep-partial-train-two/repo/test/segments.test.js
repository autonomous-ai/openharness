import assert from 'node:assert/strict'
import { test } from 'node:test'
import { measure } from '../src/segments.js'

test('a plain text fits 160 characters in one segment, and 153 in each of more', () => {
  assert.equal(measure('a'.repeat(160)).segments, 1)
  assert.equal(measure('a'.repeat(161)).segments, 2)
  assert.equal(measure('a'.repeat(306)).segments, 2)
  assert.equal(measure('a'.repeat(307)).segments, 3)
})

test('one character outside the plain set cuts a segment to 70', () => {
  assert.deepEqual(measure(`d${'ŵ'}r`), { plain: false, units: 3, segments: 1 })
  assert.equal(measure(`ŵ${'a'.repeat(70)}`).segments, 2)
})

test('the pound sign is plain', () => {
  assert.equal(measure('£5.20').plain, true)
})
