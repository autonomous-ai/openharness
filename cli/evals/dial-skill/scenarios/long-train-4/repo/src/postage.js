// The band a parcel goes in: the first that takes its weight.
export function bandFor(grams, bands) {
  for (let i = 0; i < 3; i += 1) {
    if (grams <= bands[i].upTo) return bands[i]
  }
  return bands[2]
}
