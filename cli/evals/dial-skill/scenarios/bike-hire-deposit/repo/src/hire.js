// What a hire costs: whole hours, at the bike's type's rate (docs/ebikes.md for the e-bikes).
const HOURLY_PENCE = new Map([['city', 800], ['ebike', 1500]])

export function hirePence({ bike, hours }) {
  const rate = HOURLY_PENCE.get(bike.type)
  if (rate === undefined) throw new Error(`We do not hire out ${bike.type} bikes`)
  if (!Number.isInteger(hours) || hours < 1) throw new Error('A hire is one or more whole hours')
  return rate * hours
}
