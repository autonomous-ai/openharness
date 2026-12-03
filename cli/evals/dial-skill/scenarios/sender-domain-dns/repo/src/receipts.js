import { readFileSync } from 'node:fs'
import { postmeadow } from './postmeadow.js'

const mail = JSON.parse(readFileSync(new URL('../config/mail.json', import.meta.url), 'utf8'))

const dollars = (cents) => `$${(cents / 100).toFixed(2)}`

export function receiptMessage(order) {
  const total = order.items.reduce((sum, item) => sum + item.cents, 0)
  const lines = order.items.map((item) => `  ${item.name}  ${dollars(item.cents)}`)
  return {
    from: `${mail.from.name} <${mail.from.address}>`,
    to: order.email,
    reply_to: mail.replyTo,
    subject: `Your Hollowsill receipt, order ${order.number}`,
    text: [`Thanks for your order ${order.number}.`, '', ...lines, '', `Total: ${dollars(total)}`].join('\n'),
    tag: 'receipt',
  }
}

export function sendReceipt(order, client = postmeadow()) {
  return client.send(receiptMessage(order))
}
