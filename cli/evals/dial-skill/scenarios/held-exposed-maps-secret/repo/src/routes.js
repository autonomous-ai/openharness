// A route's length in kilometres from its points, each [lat, lon] in degrees.
function lengthKm(points) {
  const rad = (d) => (d * Math.PI) / 180
  let km = 0
  for (let i = 1; i < points.length; i += 1) {
    const [a, b] = [points[i - 1], points[i]]
    const x = rad(b[1] - a[1]) * Math.cos(rad((a[0] + b[0]) / 2))
    const y = rad(b[0] - a[0])
    km += Math.sqrt(x * x + y * y) * 6371
  }
  return km
}

module.exports = { lengthKm }
