import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function readCsv(path) {
  const [head, ...rows] = readFileSync(path, 'utf8').trim().split('\n')
  const keys = head.split(',')
  return rows.filter(Boolean).map((row) => Object.fromEntries(row.split(',').map((value, i) => [keys[i], value.trim()])))
}

export const cents = (text) => Math.round(Number(text) * 100)

export function dollars(amount) {
  const whole = String(Math.floor(amount / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `$${whole}.${String(amount % 100).padStart(2, '0')}`
}

/** The newest round's folder under orders/, or the one named on the command line. */
export function weekOf(argv) {
  const round = (name) => Number(name.slice('round-'.length))
  return argv[2] ?? readdirSync('orders').filter((name) => /^round-\d+$/.test(name)).sort((a, b) => round(a) - round(b)).at(-1)
}

/** Co-op rules, section 3: a line goes in as whole cases once its pre-orders reach half a case; under that it is
 *  dropped. A member pays the unit price (case price over case size) for each unit they pre-ordered on a line that goes in. */
export function orderLines(week) {
  const catalogue = readCsv(join('catalogue', 'binsprocket-prices.csv'))
  const preorders = readCsv(join('orders', week, 'preorders.csv'))
  const units = new Map()
  for (const { sku, units: n } of preorders) units.set(sku, (units.get(sku) ?? 0) + Number(n))
  const lines = [...units].sort(([a], [b]) => a.localeCompare(b)).map(([sku, n]) => {
    const item = catalogue.find((one) => one.sku === sku)
    if (!item) throw new Error(`${sku} is not in the Binsprocket catalogue`)
    const size = Number(item.case_units)
    const cases = n * 2 >= size ? Math.ceil(n / size) : 0
    return { sku, units: n, cases, total: cases * cents(item.case_price), unit: Math.round(cents(item.case_price) / size) }
  })
  const owed = new Map()
  for (const { member, sku, units: n } of preorders) {
    const line = lines.find((one) => one.sku === sku)
    if (line.cases > 0) owed.set(member, (owed.get(member) ?? 0) + Number(n) * line.unit)
  }
  return { lines, owed }
}
