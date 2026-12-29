const SIZES = ['S', 'M', 'L', 'XL']

/** How many shirts of each size, one for each volunteer. */
function countSizes(volunteers) {
  const counts = Object.fromEntries(SIZES.map((size) => [size, 0]))
  for (const { name, size } of volunteers) {
    if (!SIZES.includes(size)) throw new Error(`${name} has no size`)
    counts[size] += 1
  }
  return counts
}

module.exports = { countSizes }
