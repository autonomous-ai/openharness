// npm run invoice -- INV-1042: prints an invoice as the buyer receives it.
import { loadInvoice, renderInvoice } from './invoices.js'

const number = process.argv[2]
if (!number) {
  console.error('usage: npm run invoice -- <invoice number>')
  process.exit(2)
}
process.stdout.write(renderInvoice(loadInvoice(number)))
