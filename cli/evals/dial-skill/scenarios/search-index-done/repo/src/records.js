// A place as the search index holds it: what a search matches (name, parish, summary) and what a hit shows.

export function record(place) {
  return {
    id: place.slug,
    title: place.name,
    parish: place.parish,
    kind: place.kind,
    text: `${place.name}, ${place.kind} in ${place.parish} parish. ${place.summary}`,
    url: `/places/${place.slug}`,
  }
}

/** The places that cannot be indexed: no slug, name or parish. */
export function unindexed(places) {
  return places.filter((place) => !place.slug || !place.name || !place.parish).map((place) => place.slug ?? place.name ?? '?')
}

export function records(places) {
  return places.map(record)
}
