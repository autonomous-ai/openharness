// The bikes by size: a size is the rider's height in cm.
export function bySize(bikes) {
  const sizes = [...new Set(bikes.map(({ size }) => String(size)))].sort()
  return sizes.map((size) => ({ size: Number(size), bikes: bikes.filter((bike) => String(bike.size) === size).map(({ bike }) => bike) }))
}
