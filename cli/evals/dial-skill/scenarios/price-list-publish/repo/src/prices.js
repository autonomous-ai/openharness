// A season's price list, from its sheet in data/prices/: the shop shows prices with VAT, to the nearest 5p, as the
// till in the nursery rounds them.
export const VAT_RATE = 0.2

export function parseSheet(text) {
  const [head, ...rows] = text.trim().split('\n').map((line) => line.split(','))
  return rows.map((cells) => Object.fromEntries(head.map((name, i) => [name, cells[i]])))
}

/** A price with VAT in pence, to the nearest 5p. */
export function withVat(exVat, rate = VAT_RATE) {
  const pence = Math.round(Number(exVat) * 100 * (1 + rate))
  return Math.round(pence / 5) * 5
}

export function priceList(season, rows) {
  const seen = new Set()
  const lines = rows.map((row) => {
    if (seen.has(row.sku)) throw new Error(`${season}: ${row.sku} is in the sheet twice`)
    seen.add(row.sku)
    const ex = Number(row.price_ex_vat)
    if (!(ex > 0)) throw new Error(`${season}: ${row.sku} has no price`)
    return { sku: row.sku, name: row.name, size: row.size, price: withVat(ex) / 100 }
  })
  return { season, currency: 'GBP', vat_included: true, lines }
}
