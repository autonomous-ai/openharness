import { price } from '../src/prices.js'
import { data } from './data.js'

for (const part of data('parts')) console.log(`${part.no}  ${part.name.padEnd(24)}${price(part.price)}`)
