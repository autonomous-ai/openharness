// What we sell. Prices in cents; weights in grams, which shipping is priced by.
export const CATALOG = [
  { sku: 'QV-WHL-1K', name: 'Wholemeal, 1 kg bag', cents: 450, grams: 1000 },
  { sku: 'QV-WHL-16K', name: 'Wholemeal, 16 kg sack', cents: 4200, grams: 16000 },
  { sku: 'QV-SPL-1K', name: 'Spelt, 1 kg bag', cents: 620, grams: 1000 },
  { sku: 'QV-RYE-1K', name: 'Dark rye, 1 kg bag', cents: 540, grams: 1000 },
  { sku: 'QV-PST-1K', name: 'Pastry flour, 1 kg bag', cents: 480, grams: 1000 },
]

export function product(sku) {
  const found = CATALOG.find((one) => one.sku === sku)
  if (!found) throw new Error(`no product ${sku}`)
  return found
}
