// The listing page's order and labels. Start times are written "H:MM" or "HH:MM", as the guides type them.

export function byStart(tours) {
  return [...tours].sort((a, b) => a.start.localeCompare(b.start))
}

export function label(tour) {
  const hours = Math.floor(tour.minutes / 60)
  const rest = tour.minutes % 60
  const length = rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
  return `${tour.start} ${tour.name} (${tour.distance_km} km, ${length})`
}
