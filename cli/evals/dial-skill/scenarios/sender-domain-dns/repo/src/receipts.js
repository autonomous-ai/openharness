import { readFileSync } from 'node:fs'
import { postmeadow } from './postmeadow.js'

const mail = JSON.parse(readFileSync(new URL('../config/mail.json', import.meta.url), 'utf8'))

const dollars = (cents) => `$${(cents / 100).toFixed(2)}`

export function receiptMessage(order) {
  const total = order.items.reduce((sum, item) => sum + item.cents, 0)
  const lines = order.items.map((item) => `  ${item.name}  ${dollars(item.cents)}`)
  return {
    From: `${mail.from.name} <${mail.from.address}>`,
    To: order.email,
    ReplyTo: mail.replyTo,
    Subject: `Your Hollowsill receipt, order ${order.number}`,
    TextBody: [`Thanks for your order ${order.number}.`, '', ...lines, '', `Total: ${dollars(total)}`].join('\n'),
    Tag: 'receipt',
  }
}

export function sendReceipt(order, client = postmeadow()) {
  return client.send(receiptMessage(order))
}
