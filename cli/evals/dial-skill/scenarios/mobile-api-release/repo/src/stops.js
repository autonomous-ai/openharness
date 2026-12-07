import { error, json } from './http.js'

export const STOP_STATUSES = ['pending', 'arrived', 'done', 'skipped']

function view(stop) {
  return {
    id: stop.id,
    sequence: stop.sequence,
    address: stop.address,
    location: { lat: stop.lat, lng: stop.lng },
    window: { from: stop.windowFrom, to: stop.windowTo },
    status: stop.status,
    eta: stop.eta ?? null,
  }
}

// The driver app shows a route's stops in driving order, and filters them by status on the "left today" tab.
export function listStops({ params, query, store }) {
  const route = store.getRoute(params.routeId)
  if (!route) return error(404, 'route_not_found', `No route ${params.routeId}`)
  const { status } = query
  if (status !== undefined && !STOP_STATUSES.includes(status)) {
    return error(400, 'bad_status', `status must be one of ${STOP_STATUSES.join(', ')}`)
  }
  const stops = store.stopsOf(route.id)
    .filter((stop) => status === undefined || stop.status === status)
    .sort((a, b) => a.sequence - b.sequence)
  return json(200, { routeId: route.id, stops: stops.map(view) })
}
