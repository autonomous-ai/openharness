/** The What's on listing: events from `today` on, soonest first. */
export function upcoming(events, today) {
  return events.filter((event) => event.date >= today).sort((a, b) => a.date > b.date)
}

export function lineOf(event) {
  return `${event.date} ${event.time}  ${event.title} (${event.price})`
}
