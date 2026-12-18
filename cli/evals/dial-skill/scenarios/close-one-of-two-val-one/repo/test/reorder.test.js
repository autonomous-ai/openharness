import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reorder } from '../src/reorder.js'

const line = { pattern: 'rookery', on_hand: 10, promised: 6, keep: 24 }

test('orders what is short, up to whole boxes', () => {
  assert.deepEqual(reorder([line]), { lines: [{ pattern: 'rookery', rolls: 24 }] })
})

test('counts what is already on order', () => {
  assert.deepEqual(reorder([line], { rookery: 12 }), { lines: [{ pattern: 'rookery', rolls: 12 }] })
  assert.deepEqual(reorder([line], { rookery: 24 }), { lines: [] })
})

test('orders nothing we have enough of', () => {
  assert.deepEqual(reorder([{ ...line, on_hand: 30 }]), { lines: [] })
})
