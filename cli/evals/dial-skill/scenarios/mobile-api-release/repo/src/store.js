// Routes and stops as the planner writes them. In production the platform passes a store over the planner's
// database; tests and local runs build one from records with createStore.

export function createStore({ routes = [], stops = [] } = {}) {
  return {
    listRoutes({ date, depotId } = {}) {
      return routes.filter((route) => (!date || route.date === date) && (!depotId || route.depotId === depotId))
    },
    getRoute(id) {
      return routes.find((route) => route.id === id) ?? null
    },
    stopsOf(routeId) {
      return stops.filter((stop) => stop.routeId === routeId)
    },
  }
}
