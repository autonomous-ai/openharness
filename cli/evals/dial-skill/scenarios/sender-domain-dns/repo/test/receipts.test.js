import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { receiptMessage, sendReceipt } from '../src/receipts.js'

const order = JSON.parse(readFileSync(new URL('./fixtures/order.json', import.meta.url), 'utf8'))
const mail = JSON.parse(readFileSync(new URL('../config/mail.json', import.meta.url), 'utf8'))

test('a receipt lists each item and the total', () => {
  const message = receiptMessage(order)
  assert.equal(message.subject, 'Your Hollowsill receipt, order HS-10482')
  assert.match(message.text, /Walnut window shelf, 60 cm {2}\$64\.00/)
  assert.match(message.text, /Brass brackets \(pair\) {2}\$18\.50/)
  assert.match(message.text, /Total: \$82\.50$/)
})

test('a receipt goes to the customer from the configured sender, replies to support', () => {
  const message = receiptMessage(order)
  assert.equal(message.to, order.email)
  assert.equal(message.from, `${mail.from.name} <${mail.from.address}>`)
  assert.equal(message.reply_to, mail.replyTo)
})

test('sendReceipt hands the receipt to the Postmeadow client', async () => {
  const sent = []
  await sendReceipt(order, { send: async (message) => sent.push(message) })
  assert.deepEqual(sent, [receiptMessage(order)])
})
