import { readFileSync } from 'node:fs'

// Our markets, from config/markets.json. A market whose pitch fee is not set yet has pitchFeePence null.
const MARKETS = JSON.parse(readFileSync(new URL('../config/markets.json', import.meta.url), 'utf8'))

export function marketOf(id) {
  const market = MARKETS[id]
  if (!market) throw new Error(`No market called ${id}`)
  return market
}
