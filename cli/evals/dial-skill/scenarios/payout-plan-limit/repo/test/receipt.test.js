import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatAmount, payoutReceipt } from '../src/receipt.js'

test('formats whole dollars', () => {
  assert.equal(formatAmount(4200), '$42')
})

test('says when a standard payout arrives', () => {
  const text = payoutReceipt({ seller: { name: 'Juniper Kiln' }, amountCents: 4200, method: 'standard' })
  assert.match(text, /Your payout of \$42 is on its way/)
  assert.match(text, /in 2 business days/)
})

test('says when an instant payout arrives', () => {
  const text = payoutReceipt({ seller: { name: 'Juniper Kiln' }, amountCents: 4200, method: 'instant' })
  assert.match(text, /within 30 minutes/)
})
