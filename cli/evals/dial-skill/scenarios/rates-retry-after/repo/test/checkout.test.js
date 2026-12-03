import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quoteTax, subtotalCents } from '../src/checkout.js'
import { createMarshtaxClient } from '../src/marshtax.js'
import { replay } from './helpers.js'

const items = [
  { sku: 'SM-FLAKE-250', unitCents: 1400, quantity: 2 },
  { sku: 'SM-SMOKED-120', unitCents: 950, quantity: 1 },
]

test('adds up the cart', () => {
  assert.equal(subtotalCents(items), 3750)
})

test('quotes tax at the address rate, in whole cents', async () => {
  const rates = createMarshtaxClient({ apiKey: 'unit-test-key', fetch: replay('rate-94110').fetch })

  const quote = await quoteTax({ items, address: { postalCode: '94110', country: 'US' } }, rates)

  assert.deepEqual(quote, { subtotalCents: 3750, taxCents: 323, totalCents: 4073, rate: 0.08625 })
})
