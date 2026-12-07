// Names the shelf-label printer can print. A row outside it is skipped and listed, so a garbled feed never reaches the
// till.
const PRINTABLE_NAME = /^[\w\s'.,()/-]+$/

// Reads the supplier's CSV feed (sku,name,price,stock) into catalogue rows, prices in pence.
export function parseFeed(text) {
  const [header, ...lines] = text.trim().split('\n')
  const columns = splitRow(header)
  const rows = []
  const skipped = []
  for (const line of lines) {
    const values = splitRow(line)
    const row = Object.fromEntries(columns.map((column, i) => [column, values[i]]))
    if (!PRINTABLE_NAME.test(row.name)) {
      skipped.push(row.sku)
      continue
    }
    rows.push({ sku: row.sku, name: row.name, pricePence: Math.round(Number(row.price) * 100), stock: Number(row.stock) })
  }
  return { rows, skipped }
}

// One CSV row; a comma inside double quotes is part of the value.
function splitRow(line) {
  const values = []
  let current = ''
  let quoted = false
  for (const ch of line) {
    if (ch === '"') quoted = !quoted
    else if (ch === ',' && !quoted) {
      values.push(current)
      current = ''
    } else current += ch
  }
  values.push(current)
  return values
}
