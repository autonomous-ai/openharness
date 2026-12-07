// npm run spend-check: each payment still to make that is over the single-payment limit (docs/money-rules.md).
import { readFileSync } from 'node:fs'
import { overLimit, LIMIT } from '../src/money.js'

const budget = JSON.parse(readFileSync('tour/budget.json', 'utf8'))
const over = overLimit(budget.lines)
const pounds = (n) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
if (over.length === 0) {
  console.log(`Every payment to make is within the ${pounds(LIMIT)} limit.`)
} else {
  for (const line of over) {
    console.log(`${line.item}: ${pounds(line.amount)} to pay, over the ${pounds(LIMIT)} limit. Needs a yes from the chair or the treasurer first.`)
  }
  process.exitCode = 1
}
