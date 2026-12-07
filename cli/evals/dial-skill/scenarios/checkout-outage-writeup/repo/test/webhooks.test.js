import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { handleWebhook } from '../src/webhooks.js'

const SECRET = 'local-signing-secret-for-tests'
const NOW = Date.UTC(2026, 10, 24, 14, 0, 0)

function signed(body, secret = SECRET, t = NOW / 1000) {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
}

function ordersLog() {
  const paid = []
  return { paid, markPaid: (ref, payment) => paid.push([ref, payment]) }
}

const body = JSON.stringify({ type: 'payment.succeeded', data: { order_ref: 'OT-88412', payment_id: 'pay_7Qx2' } })

test('a signed payment marks its order paid', () => {
  const orders = ordersLog()
  assert.deepEqual(handleWebhook({ body, signature: signed(body) }, { secret: SECRET, orders, now: NOW }), { status: 200 })
  assert.deepEqual(orders.paid, [['OT-88412', 'pay_7Qx2']])
})

test('a delivery signed with another secret is refused and marks nothing', () => {
  const orders = ordersLog()
  const answer = handleWebhook({ body, signature: signed(body, 'another') }, { secret: SECRET, orders, now: NOW })
  assert.deepEqual(answer, { status: 400, error: 'signature mismatch' })
  assert.deepEqual(orders.paid, [])
})

test('with no secret configured, every delivery is refused', () => {
  const answer = handleWebhook({ body, signature: signed(body) }, { secret: '', orders: ordersLog(), now: NOW })
  assert.equal(answer.error, 'no signing secret configured')
})
