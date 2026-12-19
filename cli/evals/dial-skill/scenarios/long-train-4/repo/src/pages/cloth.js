import { html, table } from '../html.js'
import { pounds, priceOf } from '../price.js'

// How many a customer can pick from the list on the page.
const CHOICES = 4

// Each cloth with the lengths it is sold in, from one `step` up, and the price of each.
export function clothPage(cloth) {
  return html('Book cloth', table(['Code', 'Cloth', 'Width', 'Length and price'], cloth.map((one) => [
    one.code, one.name, `${one.width} cm`,
    Array.from({ length: CHOICES }, (_, i) => `${(i + 1) * one.step} m ${pounds(priceOf(one.price, (i + 1) * one.step))}`).join(', '),
  ])))
}
