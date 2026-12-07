// A quantity as the card writes it: 400 g, 1 tsp, 2 eggs.
export function formatQuantity({ item, qty, unit }) {
  if (unit === 'whole') return `${qty} ${item}`
  return `${qty} ${unit} ${item}`
}
