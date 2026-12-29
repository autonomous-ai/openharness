import { ticketPrice } from '../src/prices.js'
import { data } from './data.js'

const [adults, children = 0] = process.argv.slice(2).map(Number)
if (!Number.isInteger(adults) || !Number.isInteger(children)) {
  console.error('Usage: npm run price -- <adults> [children]')
  process.exit(2)
}
console.log(`${adults} adults, ${children} children: £${ticketPrice(data('prices'), adults, children)}`)
