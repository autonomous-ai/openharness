import { chartOf } from '../charts/catalogue.js'
import { paperOf } from '../prints/paper.js'

// What an order costs, and the job the print room gets for it.
export function priceOf({ chart, paper, copies = 1 }) {
  if (!Number.isInteger(copies) || copies < 1) throw new Error('An order is for at least one copy')
  return (chartOf(chart).pence + paperOf(paper).pence) * copies
}

export function jobOf({ chart, paper, copies = 1 }) {
  return { chart: chartOf(chart).id, grams: paperOf(paper).grams, copies }
}
