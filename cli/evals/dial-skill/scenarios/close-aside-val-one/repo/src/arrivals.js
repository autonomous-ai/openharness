// The cleaners' sheet: one line a cottage.
const HEAD = `${'Cottage'.padEnd(10)}${'Party'.padEnd(10)}${'Guests'.padEnd(8)}From`

export function arrivals(stays) {
  const lines = stays.map((stay) => `${stay.cottage.padEnd(10)}${stay.party.padEnd(10)}${String(stay.guests).padEnd(8)}${stay.from}`)
  return [HEAD, ...lines].join('\n')
}
