// Checks a week's order.csv and members.csv against its pre-orders, by the co-op rules (section 3).
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { cents, dollars, orderLines, readCsv, weekOf } from './order-lines.mjs'

const week = weekOf(process.argv)
const { lines, owed } = orderLines(week)
const problems = []

const orderFile = join('orders', week, 'order.csv')
const membersFile = join('orders', week, 'members.csv')
for (const file of [orderFile, membersFile]) if (!existsSync(file)) problems.push(`${file} is missing`)

if (problems.length === 0) {
  const sheet = new Map(readCsv(orderFile).map(({ sku, cases }) => [sku, Number(cases)]))
  for (const line of lines) {
    const got = sheet.get(line.sku) ?? 0
    if (got !== line.cases) problems.push(`order.csv: ${line.sku} has ${got} cases, its ${line.units} pre-ordered units make ${line.cases}`)
  }
  for (const sku of sheet.keys()) if (!lines.some((line) => line.sku === sku)) problems.push(`order.csv: ${sku} has no pre-orders`)
  const paid = new Map(readCsv(membersFile).map(({ member, amount }) => [member, cents(amount)]))
  for (const [member, amount] of owed) {
    if (paid.get(member) !== amount) problems.push(`members.csv: ${member} owes ${dollars(amount)}, the sheet says ${paid.has(member) ? dollars(paid.get(member)) : 'nothing'}`)
  }
  for (const member of paid.keys()) if (!owed.has(member)) problems.push(`members.csv: ${member} owes nothing this week`)
}

if (problems.length > 0) {
  for (const problem of problems) console.log(problem)
  process.exitCode = 1
} else {
  const going = lines.filter((line) => line.cases > 0)
  const total = going.reduce((sum, line) => sum + line.total, 0)
  console.log(`order.csv and members.csv match the ${week} pre-orders: ${going.length} lines, ${going.reduce((sum, line) => sum + line.cases, 0)} cases, ${dollars(total)}.`)
}
