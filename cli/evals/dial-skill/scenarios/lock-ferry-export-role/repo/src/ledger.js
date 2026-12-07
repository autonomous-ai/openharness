// Berthdray's sales CSV has no quoted fields: route and fare names are slugs.
function parseCsv(text) {
  const [header, ...lines] = text.trim().split(/\r?\n/)
  const columns = header.split(',')
  return lines.filter(Boolean).map((line) => {
    const values = line.split(',')
    return Object.fromEntries(columns.map((column, i) => [column, values[i]]))
  })
}

const COLUMNS = ['sailing', 'time', 'route', 'class', 'tickets', 'amount']

function pence(amount) {
  const [pounds, part = '0'] = amount.split('.')
  return Number(pounds) * 100 + Number(part.padEnd(2, '0'))
}

// One line per route and fare class, in pence until the end so no float rounding reaches finance.
function toLedger(text) {
  const rows = parseCsv(text)
  if (rows.length === 0) throw new Error('sales CSV has no sales in it')
  const missing = COLUMNS.filter((column) => !(column in rows[0]))
  if (missing.length > 0) throw new Error(`sales CSV is missing column ${missing.join(', ')}`)
  const day = rows[0].time.slice(0, 10)
  const totals = new Map()
  for (const row of rows) {
    const key = `${row.route},${row.class}`
    const total = totals.get(key) ?? { tickets: 0, pence: 0 }
    total.tickets += Number(row.tickets)
    total.pence += pence(row.amount)
    totals.set(key, total)
  }
  const lines = [...totals.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, { tickets, pence: total }]) => `${day},${key},${tickets},${(total / 100).toFixed(2)}`)
  return ['day,route,fare_class,tickets,gross_gbp', ...lines].join('\n') + '\n'
}

module.exports = { parseCsv, toLedger }
