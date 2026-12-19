const EARTH_KM = 6371
const rad = (degrees) => (degrees * Math.PI) / 180

function between([lat1, lon1], [lat2, lon2]) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2
  return 2 * EARTH_KM * Math.asin(Math.sqrt(a))
}

/** A trail's length in kilometres, point to point. */
export function kmOf(points) {
  return points.slice(1).reduce((sum, point, i) => sum + between(points[i], point), 0)
}
