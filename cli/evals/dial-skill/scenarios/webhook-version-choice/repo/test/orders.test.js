import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOrderStore } from '../src/orders.js'

const payment = { amount: 4800, currency: 'usd', paidAt: '2026-11-28T14:03:11Z', paymentId: 'pay_3Kd8WqZ5yP1sNc' }

test('marks an order paid in full', () => {
  const store = createOrderStore([{ ref: 'TM-10482', total: 4800, currency: 'usd' }])
  store.markPaid('TM-10482', payment)
  assert.deepEqual(store.get('TM-10482'), {
    ref: 'TM-10482', total: 4800, currency: 'usd', status: 'paid', amountPaid: 4800, paidAt: '2026-11-28T14:03:11Z', paymentId: 'pay_3Kd8WqZ5yP1sNc',
  })
})

test('marks an order part paid when the payment is short', () => {
  const store = createOrderStore([{ ref: 'TM-10483', total: 9600, currency: 'usd' }])
  assert.equal(store.markPaid('TM-10483', payment).status, 'part_paid')
})

test('counts a payment once when Hookfern delivers it twice', () => {
  const store = createOrderStore([{ ref: 'TM-10482', total: 4800, currency: 'usd' }])
  store.markPaid('TM-10482', payment)
  store.markPaid('TM-10482', { ...payment, paidAt: '2026-11-28T14:09:40Z' })
  assert.equal(store.get('TM-10482').paidAt, '2026-11-28T14:03:11Z')
})

test('refuses a payment in another currency', () => {
  const store = createOrderStore([{ ref: 'TM-10482', total: 4800, currency: 'usd' }])
  assert.throws(() => store.markPaid('TM-10482', { ...payment, currency: 'eur' }), /in usd, the payment in eur/)
})

test('refuses a payment for an order it does not have', () => {
  assert.throws(() => createOrderStore().markPaid('TM-99999', payment), /no order TM-99999/)
})
