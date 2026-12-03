import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadInvoice, renderInvoice, subtotal } from '../src/invoices.js'
import { loadRates, rateFor } from '../src/levywell.js'

test('adds every line into the subtotal', () => {
  assert.equal(subtotal(loadInvoice('INV-1041')), 4200)
  assert.equal(subtotal(loadInvoice('INV-1042')), 3700 + 2997 + 2700 + 2400)
})

test('prints each line, the subtotal and the total', () => {
  const text = renderInvoice(loadInvoice('INV-1042'))
  assert.match(text, /^Ledgerkiln Ceramics · Invoice INV-1042$/m)
  assert.match(text, /^3 × Linen napkins, pack of 6 +\$29\.97$/m)
  assert.match(text, /^Subtotal +\$117\.97$/m)
  assert.match(text, /^Total +\$117\.97$/m)
})

test('has a Levywell rate for every category our invoices use', () => {
  const rates = loadRates()
  for (const number of ['INV-1041', 'INV-1042']) {
    for (const line of loadInvoice(number).lines) assert.equal(typeof rateFor(rates, line.category), 'number')
  }
})
