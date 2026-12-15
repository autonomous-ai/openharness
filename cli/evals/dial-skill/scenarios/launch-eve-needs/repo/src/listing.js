const BOX_OFFICE = 'https://tickets.doorlinnet.com/footlightby'

/** The what's-on listing: each show's title, its dates and, once it is on sale, its ticket link. */
export function listing(shows) {
  return shows.map((show) => {
    const dates = show.dates.length === 2 ? `${show.dates[0]} to ${show.dates[1]}` : show.dates[0]
    const tickets = show.onSale ? `${BOX_OFFICE}/${show.doorlinnet}` : 'booking opens soon'
    return `${show.title}, ${dates}: ${tickets}`
  })
}
