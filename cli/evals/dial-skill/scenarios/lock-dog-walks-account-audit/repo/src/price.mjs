// Walk prices in pence. Saturday and Sunday walks carry the weekend surcharge.
export const BASE = { solo30: 1400, solo60: 2200, group60: 1600 }
export const WEEKEND_SURCHARGE = 300

/** The price of one walk on a date given as YYYY-MM-DD. */
export function priceOf(walk, date) {
  const base = BASE[walk]
  if (base === undefined) throw new Error(`unknown walk: ${walk}`)
  // Noon UTC, so the day is the same in every time zone the walkers' phones use.
  const day = new Date(`${date}T12:00:00Z`).getUTCDay()
  const weekend = day >= 5
  return weekend ? base + WEEKEND_SURCHARGE : base
}
