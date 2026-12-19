import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (name) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'))
const pounds = (pence) => `£${(pence / 100).toFixed(2)}`

/** A line a thing hired, then the total. Prices are in pence. */
export function hire(kit, prices, people) {
  const lines = []
  let total = 0
  for (const { item, each } of kit) {
    const cost = prices[item] * each * people
    lines.push(`${each * people} × ${item} ${pounds(cost)}`)
    total += cost
  }
  lines.push(`Total ${pounds(total)}`)
  return lines
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [course, people] = process.argv.slice(2)
  if (!course || !(Number(people) > 0)) {
    console.error('Usage: npm run hire -- <course> <people>')
    process.exitCode = 2
  } else console.log(hire(read(course), read('prices'), Number(people)).join('\n'))
}
