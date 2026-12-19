import { findParts } from '../src/search.js'
import { price } from '../src/prices.js'
import { data, wordOr } from './data.js'

const words = wordOr('npm run find -- <number or name>')
const found = findParts(data('parts'), words)
for (const part of found) console.log(`${part.no}  ${part.name}, ${part.stock} in stock, ${price(part.price)}`)
if (found.length === 0) console.log(`Nothing found for ${words}.`)
