import { error, json } from './http.js'

const DATE = /^\d{4}-\d{2}-\d{2}$/

function view(route, stopCount) {
  return {
    id: route.id,
    date: route.date,
    depotId: route.depotId,
    driverId: route.driverId,
    status: route.status,
    stopCount,
  }
}

export function listRoutes({ query, store }) {
  const { date, depotId } = query
  if (date !== undefined && !DATE.test(date)) return error(400, 'bad_date', 'date must be YYYY-MM-DD')
  const routes = store.listRoutes({ date, depotId })
  return json(200, { routes: routes.map((route) => view(route, store.stopsOf(route.id).length)) })
}

export function getRoute({ params, store }) {
  const route = store.getRoute(params.routeId)
  if (!route) return error(404, 'route_not_found', `No route ${params.routeId}`)
  return json(200, view(route, store.stopsOf(route.id).length))
}
