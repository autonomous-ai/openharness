'use strict'

// Routeglebe's checks, as its feed rules list them (docs/routeglebe-feed-rules.md). An error makes Routeglebe reject
// the upload; a warning is shown in its upload report and changes nothing.
const CALENDAR_WARN_DAYS = 120

const minutes = (time) => {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

const dateOf = (yyyymmdd) => new Date(`${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}T00:00:00Z`)

function validate(feed, { today }) {
  const errors = []
  const warnings = []
  const error = (rule, file, line, text) => errors.push({ rule, file, line, text })

  for (const name of feed.missing) error('required-files', name, 0, 'the file is missing')

  for (const stop of feed.stops) {
    const lat = Number(stop.stop_lat)
    const lon = Number(stop.stop_lon)
    if (stop.stop_lat === '' || stop.stop_lon === '' || !(lat >= -90 && lat <= 90) || !(lon >= -180 && lon <= 180)) {
      error('stop-coordinates', 'stops.txt', stop.line, `stop ${stop.stop_id} (${stop.stop_name}) has no valid coordinates`)
    }
  }

  const routes = new Set(feed.routes.map((route) => route.route_id))
  const services = new Set(feed.calendar.map((service) => service.service_id))
  for (const trip of feed.trips) {
    if (!routes.has(trip.route_id)) error('trip-route', 'trips.txt', trip.line, `trip ${trip.trip_id} names route ${trip.route_id}, which routes.txt does not hold`)
    if (!services.has(trip.service_id)) error('trip-service', 'trips.txt', trip.line, `trip ${trip.trip_id} names service ${trip.service_id}, which calendar.txt does not hold`)
  }

  const trips = new Set(feed.trips.map((trip) => trip.trip_id))
  const stops = new Set(feed.stops.map((stop) => stop.stop_id))
  for (const name of ['stops', 'trips', 'stop_times', 'calendar', 'routes']) {
    const seen = new Map()
    for (const row of feed[name]) {
      if (seen.has(row.raw)) error('duplicate-row', `${name}.txt`, row.line, `the same row as line ${seen.get(row.raw)}`)
      else seen.set(row.raw, row.line)
    }
  }

  // Each trip's stops in sequence order: the sequence rises and the times never go back. A duplicate row is reported
  // once, as a duplicate, and left out here.
  const byTrip = new Map()
  const seenRows = new Set()
  for (const row of feed.stop_times) {
    if (seenRows.has(row.raw)) continue
    seenRows.add(row.raw)
    if (!trips.has(row.trip_id)) error('stop-times-trip', 'stop_times.txt', row.line, `trip ${row.trip_id} is not in trips.txt`)
    if (!stops.has(row.stop_id)) error('stop-times-stop', 'stop_times.txt', row.line, `stop ${row.stop_id} is not in stops.txt`)
    byTrip.set(row.trip_id, [...(byTrip.get(row.trip_id) ?? []), row])
  }
  for (const [trip, rows] of byTrip) {
    const ordered = [...rows].sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence))
    for (let i = 1; i < ordered.length; i++) {
      const before = ordered[i - 1]
      const row = ordered[i]
      if (Number(row.stop_sequence) === Number(before.stop_sequence)) {
        error('stop-times-order', 'stop_times.txt', row.line, `trip ${trip} has stop_sequence ${row.stop_sequence} twice`)
      } else if (minutes(row.arrival_time) < minutes(before.departure_time)) {
        error('stop-times-order', 'stop_times.txt', row.line,
          `trip ${trip} reaches stop ${row.stop_id} (sequence ${row.stop_sequence}) at ${row.arrival_time.slice(0, 5)}, before it leaves stop ${before.stop_id} (sequence ${before.stop_sequence}) at ${before.departure_time.slice(0, 5)}`)
      }
    }
  }

  for (const service of feed.calendar) {
    const days = Math.round((dateOf(service.end_date) - dateOf(today.replaceAll('-', ''))) / 86_400_000)
    if (days < 0) error('calendar-end', 'calendar.txt', service.line, `service ${service.service_id} ended on ${service.end_date}`)
    else if (days <= CALENDAR_WARN_DAYS) warnings.push({ rule: 'calendar-end', file: 'calendar.txt', line: service.line, text: `service ${service.service_id} ends on ${service.end_date}, in ${days} days` })
  }

  return { errors, warnings }
}

module.exports = { validate, CALENDAR_WARN_DAYS }
