const EARTH_KM = 6371
const rad = (deg) => (deg * Math.PI) / 180

/** The walk's length in kilometres, point to point along the track. */
export function distanceKm(points) {
  let total = 0
  for (let i = 1; i < points.length; i++) {
    const [lat1, lon1] = points[i - 1]
    const [lat2, lon2] = points[i]
    const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2
    total += 2 * EARTH_KM * Math.asin(Math.sqrt(a))
  }
  return total
}

/** The walk's total climb in metres: every rise between two points, added up. */
export function climbM(points) {
  let total = 0
  for (let i = 1; i < points.length; i++) total += Math.max(0, points[i][2] - points[i - 1][2])
  return total
}
