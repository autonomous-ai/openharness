import assert from 'node:assert/strict'
import { test } from 'node:test'
import { application } from '../src/apply.js'

test('an application lists each date once, in order, and costs them all', () => {
  assert.deepEqual(application({ market: 'saturday', trader: 'TR-1182', dates: ['2025-12-20', '2025-12-13', '2025-12-20'] }), {
    market: 'saturday', trader: 'TR-1182', dates: ['2025-12-13', '2025-12-20'], amount: 4000, currency: 'gbp',
  })
})
