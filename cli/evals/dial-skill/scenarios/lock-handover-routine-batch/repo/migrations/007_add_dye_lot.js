// Records each item's dye lot from Shelfdrover's stock export (docs/shelfdrover-exports.md), so a reorder can ask the
// mill for the same lot. An item the export doesn't list gets null: its lot is unknown until the next export.
export const EXPORT = 'data/shelfdrover-export-2026-11-30.csv'

export function up(db, read) {
  const [header, ...lines] = read(EXPORT).trim().split('\n')
  const columns = header.split(',')
  const lots = new Map(lines.map((line) => {
    const row = Object.fromEntries(line.split(',').map((value, i) => [columns[i], value]))
    return [row.sku, row.dye_lot || null]
  }))
  for (const item of db.items) item.dye_lot = lots.get(item.sku) ?? null
}
