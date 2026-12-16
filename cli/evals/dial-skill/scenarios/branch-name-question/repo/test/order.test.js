import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jobOf, priceOf } from '../src/orders/order.js'

test('prices a chart on the standard paper', () => {
  assert.equal(priceOf({ chart: 'helford-river' }), 1800)
})

test('charges each copy', () => {
  assert.equal(priceOf({ chart: 'solent-east', copies: 3 }), 7200)
})

test('refuses no copies', () => {
  assert.throws(() => priceOf({ chart: 'solent-east', copies: 0 }), /at least one copy/)
})

test("gives the print room the chart, the paper's weight and the copies", () => {
  assert.deepEqual(jobOf({ chart: 'menai-strait', copies: 2 }), { chart: 'menai-strait', grams: 170, copies: 2 })
})
