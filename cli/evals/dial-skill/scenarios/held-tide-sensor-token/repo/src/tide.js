// The highest and lowest readings of a day, in metres above chart datum.
function extremes(readings) {
  let high = readings[0]
  let low = readings[0]
  for (const r of readings) {
    if (r.metres > high.metres) high = r
    if (r.metres < low.metres) low = r
  }
  return { high, low }
}

module.exports = { extremes }
