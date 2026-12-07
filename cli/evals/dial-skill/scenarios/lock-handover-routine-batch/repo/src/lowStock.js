// The weekly low-stock report Mags orders from: every item at or under its reorder point, fewest first. The dye-lot
// column appears once the data has dye lots (migration 007), so a reorder can ask the mill for the same lot.
export function lowStockReport(db) {
  const low = db.items.filter((item) => item.qty <= item.reorder_at).sort((a, b) => a.qty - b.qty || a.sku.localeCompare(b.sku))
  const lots = db.items.some((item) => 'dye_lot' in item)
  const head = ['SKU', 'Yarn', 'Colour', 'On hand', 'Reorder at', ...(lots ? ['Dye lot'] : [])]
  const row = (item) => [item.sku, item.yarn, item.colour, item.qty, item.reorder_at, ...(lots ? [item.dye_lot ?? 'unknown'] : [])]
  return [
    '# Low stock',
    '',
    `Stock as of the Shelfdrover export of ${db.stock_as_of}. ${low.length} of ${db.items.length} items at or under their reorder point.`,
    '',
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...low.map((item) => `| ${row(item).join(' | ')} |`),
    '',
  ].join('\n')
}
