// The shop's stock after a day of till events: a sale takes items off the shelf, a return or a delivery puts them back.
export function applyEvents(stock, events) {
  const next = { ...stock }
  for (const event of events) {
    const have = next[event.sku] ?? 0
    switch (event.type) {
      case 'sale':
        next[event.sku] = have - event.qty
        break
      case 'return':
        next[event.sku] = have + event.qty
      case 'delivery':
        next[event.sku] = (next[event.sku] ?? 0) + event.qty
        break
      default:
        throw new Error(`Unknown till event: ${event.type}`)
    }
  }
  return next
}
