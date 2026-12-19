import { price } from './prices.js'

// What a parcel costs to post: the first band it is light enough for. The bands go from light to heavy.
export function postageLine(bands, grams) {
  const band = bands.find(({ up_to_g: most }) => grams <= most)
  if (!band) return `${grams} g is too heavy: we post up to ${bands.at(-1).up_to_g} g.`
  return `${grams} g: ${price(band.here)} here, ${price(band.abroad)} abroad.`
}
