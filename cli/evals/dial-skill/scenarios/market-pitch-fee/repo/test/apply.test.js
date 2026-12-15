import assert from 'node:assert/strict'
import { test } from 'node:test'
import { application } from '../src/apply.js'

test('an application lists each date once, in order, and costs them all', () => {
  assert.deepEqual(application({ market: 'saturday', trader: 'TR-1182', dates: ['2026-12-19', '2026-12-12', '2026-12-19'] }), {
    market: 'saturday', trader: 'TR-1182', dates: ['2026-12-12', '2026-12-19'], amount: 4000, currency: 'gbp',
  })
})
