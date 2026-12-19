import { data, took } from './data.js'

let checked = 0
const wrong = []
for (const kind of ['cloth', 'paper', 'leather', 'thread', 'tools']) {
  for (const { code, price, cost } of data(kind)) {
    checked += 1
    if (typeof price !== 'number') wrong.push(`data/${kind}.json: ${code}'s price is in quotes, and it must be a number`)
    else if (price <= cost) wrong.push(`data/${kind}.json: ${code} sells at ${price} and cost us ${cost}`)
  }
}
for (const line of wrong) console.log(line)
if (wrong.length > 0) process.exitCode = 1
else console.log(`${checked} prices checked, all above cost (${took()})`)
