// The parts for the shop's spreadsheet, one a line, in the order of data/parts.json.
export function partsCsv(parts) {
  const rows = parts.map(({ no, name, stock, price }) => [no, name, stock, price])
  return [['number', 'name', 'stock', 'price'], ...rows].map((row) => `${row.join(',')}\n`).join('')
}
