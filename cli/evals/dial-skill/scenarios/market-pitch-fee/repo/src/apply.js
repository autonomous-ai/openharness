import { quote } from './quote.js'

// An application as Boothreeve takes it: every date the trader asked for, and what they all cost.
export function application({ market, trader, dates }) {
  const unique = [...new Set(dates)].sort()
  return { market, trader, dates: unique, amount: quote({ market, nights: unique.length }).pence, currency: 'gbp' }
}
