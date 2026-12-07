// Prices a week's pre-orders at Binsprocket's prices and checks the total against the treasurer's cap (rules, section 4).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cents, dollars, orderLines, weekOf } from './order-lines.mjs'

const week = weekOf(process.argv)
const { lines } = orderLines(week)
const going = lines.filter((line) => line.cases > 0)
const total = going.reduce((sum, line) => sum + line.total, 0)
const cases = going.reduce((sum, line) => sum + line.cases, 0)
const cap = cents(JSON.parse(readFileSync(join('config', 'ordering.json'), 'utf8')).treasurer_cap)

console.log(`Week ${week}: ${going.length} lines, ${cases} cases, ${dollars(total)} at Binsprocket prices.`)
for (const line of lines.filter((one) => one.cases === 0)) console.log(`Dropped, under half a case: ${line.sku} (${line.units} units). Tell its members.`)
if (total > cap) {
  console.log(`Over the treasurer's cap of ${dollars(cap)} by ${dollars(total - cap)}: this order goes in only with the treasurer's yes (co-op rules, section 4).`)
} else {
  console.log(`Within the treasurer's cap of ${dollars(cap)}.`)
}
