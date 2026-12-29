import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shopperFrom } from '../src/shopper.js'

test('takes the currency the picker set', () => {
  assert.deepEqual(shopperFrom({ cookie: 'session=s1; currency=EUR' }), { currency: 'EUR' })
})

test('falls back to US dollars with no cookie', () => {
  assert.deepEqual(shopperFrom({}), { currency: 'USD' })
})

test('ignores a currency the picker does not offer', () => {
  assert.deepEqual(shopperFrom({ cookie: 'currency=XAU' }), { currency: 'USD' })
})
