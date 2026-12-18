import { readHarvest } from './harvest.js'

export function bedTotals(lifts) {
  const totals = new Map()
  for (const { bed, dozens } of lifts) totals.set(bed, (totals.get(bed) ?? 0) + dozens)
  return totals
}

if (import.meta.main) {
  for (const [bed, dozens] of bedTotals(readHarvest())) console.log(`${bed}  ${dozens} dozen`)
}
