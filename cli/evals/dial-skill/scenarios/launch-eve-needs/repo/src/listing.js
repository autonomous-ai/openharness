const BOX_OFFICE = 'https://tickets.doorlinnet.com/footlightby'

/** The what's-on listing: each show's title, its run and, once it is on sale, its ticket link. */
export function listing(shows) {
  return shows.map((show) => {
    const tickets = show.onSale ? `${BOX_OFFICE}/${show.doorlinnet}` : 'booking opens soon'
    return `${show.title}, ${show.runs}: ${tickets}`
  })
}
