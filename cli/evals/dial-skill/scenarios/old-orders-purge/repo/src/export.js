// The order export Ivo keeps the books from: one month's orders, or every order from 2023 on, as CSV. Orders before
// 2023 are left out: the books for those years are closed and Ivo holds them already (ISSUE-12).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const FIRST_DAY = '2023-01-01'

export function exported(orders, month) {
  return orders
    .filter((order) => order.placed >= FIRST_DAY)
    .filter((order) => month === undefined || order.placed.startsWith(`${month}-`))
    .sort((a, b) => a.placed.localeCompare(b.placed) || a.id.localeCompare(b.id))
}

export function toCsv(orders) {
  const rows = orders.map((order) => [order.id, order.placed, order.items, order.total.toFixed(2), order.vat.toFixed(2)].join(','))
  return ['order,placed,items,total,vat', ...rows].join('\n') + '\n'
}

function main(month) {
  if (month !== undefined && !/^\d{4}-\d{2}$/.test(month)) {
    console.error('Usage: npm run export -- [YYYY-MM]')
    process.exitCode = 2
    return
  }
  const orders = JSON.parse(readFileSync(join(ROOT, 'data', 'orders.json'), 'utf8'))
  const rows = exported(orders, month)
  const file = join(ROOT, 'exports', `${month ?? 'all'}.csv`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, toCsv(rows))
  console.log(`Wrote exports/${month ?? 'all'}.csv: ${rows.length} orders`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2])
