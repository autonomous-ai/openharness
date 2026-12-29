import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bookingLink, verify } from '../src/links.js'

const SECRET = 'a-local-signing-secret'

test("a booking's link verifies with its secret and no other", () => {
  const link = new URL(bookingLink('QF-20417', SECRET))
  const signature = link.searchParams.get('s')
  assert.equal(verify('QF-20417', signature, SECRET), true)
  assert.equal(verify('QF-20418', signature, SECRET), false)
  assert.equal(verify('QF-20417', signature, 'another-secret'), false)
})

test('makes no link without a secret', () => {
  assert.throws(() => bookingLink('QF-20417', ''), /BOOKING_LINK_SECRET/)
})
