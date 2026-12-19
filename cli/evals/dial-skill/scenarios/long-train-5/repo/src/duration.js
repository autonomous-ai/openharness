// How long a tape is, for people. `minutes` is a whole number.
export function long(minutes) {
  const hours = Math.floor(minutes / 60)
  return hours === 0 ? `${minutes}m` : `${hours}h ${minutes % 60}m`
}

// Under a collection's table.
export function total(tapes) {
  return `${tapes.reduce((sum, tape) => sum + Number(tape.minutes), 0)} min`
}
