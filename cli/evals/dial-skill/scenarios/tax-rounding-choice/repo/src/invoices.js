import { readFileSync } from 'node:fs'
import { formatCents } from './money.js'

const INVOICES = new URL('../data/invoices/', import.meta.url)
const WIDTH = 52

export function loadInvoice(number) {
  return JSON.parse(readFileSync(new URL(`${number}.json`, INVOICES), 'utf8'))
}

export function lineAmount(line) {
  return line.quantity * line.unit_price_cents
}

export function subtotal(invoice) {
  return invoice.lines.reduce((sum, line) => sum + lineAmount(line), 0)
}

function row(label, cents) {
  const amount = formatCents(cents)
  return `${label.padEnd(WIDTH - amount.length)}${amount}`
}

/** The invoice as the buyer receives it. */
export function renderInvoice(invoice) {
  const total = subtotal(invoice)
  return [
    `Ledgerkiln Ceramics · Invoice ${invoice.number}`,
    `Billed to: ${invoice.buyer}`,
    `Issued: ${invoice.issued}   Due: ${invoice.due}`,
    '',
    ...invoice.lines.map((line) => row(`${line.quantity} × ${line.description}`, lineAmount(line))),
    '',
    row('Subtotal', total),
    row('Total', total),
    '',
    'Questions? billing@ledgerkiln.com',
    '',
  ].join('\n')
}
