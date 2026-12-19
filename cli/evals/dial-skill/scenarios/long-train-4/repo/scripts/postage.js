import { bandFor } from '../src/postage.js'
import { pounds } from '../src/price.js'
import { data } from './data.js'

const grams = Number(process.argv[2])
if (!(grams > 0)) {
  for (const { band, upTo, price } of data('postage')) console.log(`${band.padEnd(14)}up to ${String(upTo).padStart(5)} g   ${pounds(price)}`)
} else {
  const { band, price } = bandFor(grams, data('postage'))
  console.log(`${grams} g: ${band}, ${pounds(price)}`)
}
