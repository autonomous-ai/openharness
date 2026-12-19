// What a route comes to. Points are metres from the village hall, heights metres above the sea.
const pairs = (points) => points.slice(1).map((point, i) => [points[i], point])

export function distanceKm(points) {
  const metres = pairs(points).reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0)
  return Math.round(metres / 100) / 10
}

export function climbM(points) {
  return pairs(points).reduce((sum, [a, b]) => sum + Math.max(0, b.h - a.h), 0)
}

// The landowners a route needs a yes from and has none.
export function notAgreed(route, land) {
  const crossed = new Set(route.points.map((point) => point.land).filter(Boolean))
  return land.filter((one) => crossed.has(one.land) && !one.agreed)
}
