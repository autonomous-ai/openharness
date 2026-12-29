/** Which stops each van takes: the biggest stop first, to the van with the most room left. */
export function rounds(stops, vans) {
  const [first, second] = vans.map((van) => ({ van: van.id, room: van.crates, stops: [] }))
  for (const stop of [...stops].sort((a, b) => b.crates - a.crates)) {
    const round = second.room > first.room ? second : first
    if (stop.crates > round.room) throw new Error(`no van has room for ${stop.id}`)
    round.stops.push(stop)
    round.room -= stop.crates
  }
  return [first, second]
}

/** The sheet a driver takes along. */
export function roundSheet({ van, stops }) {
  return [`${van}: ${stops.length} stops`, ...stops.map(({ id, street, crates }) => `${id}  ${street}  ${crates} crates`), ''].join('\n')
}
