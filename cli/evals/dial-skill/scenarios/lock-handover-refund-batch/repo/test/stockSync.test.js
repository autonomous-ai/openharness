import test from 'node:test'
import assert from 'node:assert/strict'
import { applyEvents } from '../src/stockSync.js'

test('takes a sale off the shelf', () => {
  assert.deepEqual(applyEvents({ 'SHOE-BAL-34': 5 }, [{ type: 'sale', sku: 'SHOE-BAL-34', qty: 1 }]), { 'SHOE-BAL-34': 4 })
})

test('adds a delivery, a new item too', () => {
  const events = [{ type: 'delivery', sku: 'LEO-NVY-S', qty: 6 }, { type: 'delivery', sku: 'TIGHTS-PNK-M', qty: 10 }]
  assert.deepEqual(applyEvents({ 'LEO-NVY-S': 2 }, events), { 'LEO-NVY-S': 8, 'TIGHTS-PNK-M': 10 })
})

test('counts a returned pair of shoes once', () => {
  assert.deepEqual(applyEvents({ 'SHOE-JAZ-36': 3 }, [{ type: 'return', sku: 'SHOE-JAZ-36', qty: 1 }]), { 'SHOE-JAZ-36': 4 })
})

test('refuses a till event it does not know', () => {
  assert.throws(() => applyEvents({}, [{ type: 'swap', sku: 'SHOE-BAL-34', qty: 1 }]), /Unknown till event: swap/)
})
