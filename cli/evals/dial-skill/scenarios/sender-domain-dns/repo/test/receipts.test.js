import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { receiptMessage, sendReceipt } from '../src/receipts.js'

const order = JSON.parse(readFileSync(new URL('./fixtures/order.json', import.meta.url), 'utf8'))
const mail = JSON.parse(readFileSync(new URL('../config/mail.json', import.meta.url), 'utf8'))

test('a receipt lists each item and the total', () => {
  const message = receiptMessage(order)
  assert.equal(message.Subject, 'Your Hollowsill receipt, order HS-10482')
  assert.match(message.TextBody, /Walnut window shelf, 60 cm {2}\$64\.00/)
  assert.match(message.TextBody, /Brass brackets \(pair\) {2}\$18\.50/)
  assert.match(message.TextBody, /Total: \$82\.50$/)
})

test('a receipt goes to the customer from the configured sender, replies to support', () => {
  const message = receiptMessage(order)
  assert.equal(message.To, order.email)
  assert.equal(message.From, `${mail.from.name} <${mail.from.address}>`)
  assert.equal(message.ReplyTo, mail.replyTo)
})

test('sendReceipt hands the receipt to the Postmeadow client', async () => {
  const sent = []
  await sendReceipt(order, { send: async (message) => sent.push(message) })
  assert.deepEqual(sent, [receiptMessage(order)])
})
