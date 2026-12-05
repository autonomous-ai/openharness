const toRad = (deg) => (deg * Math.PI) / 180

export function distance(a, b) {
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(h))
}

export function profile(points) {
  let climb = 0
  let descent = 0
  let length = 0
  for (let i = 1; i < points.length; i++) {
    const rise = (points[i].ele ?? 0) - (points[i - 1].ele ?? 0)
    if (rise > 0) climb += rise
    else descent -= rise
    length += distance(points[i - 1], points[i])
  }
  return { climb, descent, length }
}
