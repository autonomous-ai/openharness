import assert from 'node:assert/strict'
import { test } from 'node:test'
import { qm } from '../src/lib/analytics.js'
import { subscribe } from '../src/newsletter/subscribe.js'

test('joins each ticked list once', () => {
  assert.deepEqual(subscribe('usr_4be1c07a9d2f', ['sales', 'new-arrivals', 'sales']), { userId: 'usr_4be1c07a9d2f', lists: ['sales', 'new-arrivals'] })
  assert.deepEqual(qm.pending().at(-1).properties.lists, ['sales', 'new-arrivals'])
})

test('refuses a list the shop does not have, or none', () => {
  assert.throws(() => subscribe('usr_4be1c07a9d2f', ['daily']), /unknown list: daily/)
  assert.throws(() => subscribe('usr_4be1c07a9d2f', []), /no list ticked/)
})
