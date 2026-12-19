import assert from 'node:assert/strict'
import { test } from 'node:test'
import { payments } from '../src/shares.js'

test('a member is paid by the shares they hold', () => {
  const paid = payments(1000, [{ name: 'A', shares: 300 }, { name: 'B', shares: 100 }])
  assert.deepEqual(paid.map(({ pence }) => pence), [750, 250])
})
