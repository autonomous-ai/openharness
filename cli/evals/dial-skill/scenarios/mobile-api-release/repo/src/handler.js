import { notFound, error } from './http.js'
import { errorEvent } from './monitoring.js'
import { getRoute, listRoutes } from './routes.js'
import { listStops } from './stops.js'

const TABLE = [
  ['GET', /^\/v1\/routes$/, [], listRoutes],
  ['GET', /^\/v1\/routes\/([^/]+)$/, ['routeId'], getRoute],
  ['GET', /^\/v1\/routes\/([^/]+)\/stops$/, ['routeId'], listStops],
]

// The platform's entry point. It checks the driver's token before calling us, and reports what we put in
// `report` to Stackmorrow.
export function handle(request, { store, report = () => {} }) {
  for (const [method, pattern, names, action] of TABLE) {
    const found = pattern.exec(request.path)
    if (!found || request.method !== method) continue
    const params = Object.fromEntries(names.map((name, i) => [name, decodeURIComponent(found[i + 1])]))
    try {
      return action({ params, query: request.query ?? {}, store })
    } catch (err) {
      report(errorEvent(err, request))
      return error(500, 'internal', 'Something went wrong on our side')
    }
  }
  return notFound(`No endpoint ${request.method} ${request.path}`)
}
