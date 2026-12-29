/** Beer duty arithmetic, as Kegquill checks it (docs/kegquill-returns.md): litres of pure alcohol to two places,
 *  rounded down, then the rate, in pence so no float drifts. */

/** Litres of pure alcohol in `litres` of beer at `abv` percent, rounded down to two places. */
export function litresOfPureAlcohol(litres, abv) {
  // litres × abv is hundredths of a litre; rounding off the float's tail first keeps 1200 × 3.8 at 4560.
  return Math.floor(Math.round(litres * abv * 1e4) / 1e4) / 100
}

/** The exact duty on `lpa` litres of pure alcohol, in pence, before any rounding. */
export function exactPence(lpa, ratePerLpa) {
  return Math.round(lpa * 100) * Math.round(ratePerLpa * 100) / 100
}

export const ROUNDINGS = ['line', 'return']

/** Each line's duty and the return's total, in pounds, rounded down to the penny per line or once for the return. */
export function dutyDue({ lines, spoilt = [], ratePerLpa, rounding }) {
  if (!ROUNDINGS.includes(rounding)) throw new Error(`rounding must be ${ROUNDINGS.join(' or ')}`)
  const priced = (items) => items.map((item) => {
    const lpa = litresOfPureAlcohol(item.litres, item.abv)
    const pence = exactPence(lpa, ratePerLpa)
    return { ...item, lpa, pence: rounding === 'line' ? Math.floor(pence) : pence }
  })
  const owed = priced(lines)
  const back = priced(spoilt)
  const sum = (items) => items.reduce((total, item) => total + item.pence, 0)
  const totalPence = Math.floor(sum(owed) - sum(back))
  const pounds = (pence) => (rounding === 'line' ? pence / 100 : Math.round(pence * 100) / 10_000)
  return {
    lines: owed.map(({ pence, ...item }) => ({ ...item, duty: pounds(pence) })),
    spoilt: back.map(({ pence, ...item }) => ({ ...item, duty: pounds(pence) })),
    total: totalPence / 100,
  }
}
