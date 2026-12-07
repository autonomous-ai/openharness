// Postage for an order: the cheapest band its weight fits, and nothing once the basket reaches the free-shipping
// threshold. Bands are listed lightest first in config/shipping.json.
export function quote(weightGrams, subtotalPence, config) {
  if (subtotalPence >= config.free_over_pence) return 0
  const band = config.bands.find((b) => weightGrams <= b.max_grams)
  if (!band) throw new Error(`No band takes ${weightGrams} g: split the parcel`)
  return band.price_pence
}
