import { familyPrice } from '../src/prices.js'
import { data, pick } from './data.js'

const level = pick(['beginner', 'steady', 'confident'], 'a level, then how many children')
const children = Number(process.argv[3] ?? 1)
console.log(`${level}, ${children} ${children === 1 ? 'child' : 'children'}: £${familyPrice(data('prices'), level, children)}`)
