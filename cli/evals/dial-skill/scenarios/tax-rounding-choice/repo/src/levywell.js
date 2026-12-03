import { readFileSync } from 'node:fs'

const API = 'https://api.levywell.com/v2'

/** Levywell's current rates for a postal code. Only the monthly rates job in the ops repo calls this; the app reads the
 *  copy that job commits (loadRates). */
export async function fetchRates(postalCode, apiKey = process.env.LEVYWELL_API_KEY) {
  const res = await fetch(`${API}/rates?postal_code=${encodeURIComponent(postalCode)}`, {
    headers: { authorization: `Bearer ${apiKey}` },
  })
  if (!res.ok) throw new Error(`Levywell rates for ${postalCode}: HTTP ${res.status}`)
  return res.json()
}

/** The rate set committed in data/levywell-rates.json. */
export function loadRates() {
  return JSON.parse(readFileSync(new URL('../data/levywell-rates.json', import.meta.url), 'utf8'))
}

/** The combined rate of a product category, as a decimal fraction. */
export function rateFor(rateSet, category) {
  const rate = rateSet.rates[category]
  if (rate === undefined) throw new Error(`Levywell has no rate for category "${category}" in ${rateSet.postal_code}`)
  return rate
}
