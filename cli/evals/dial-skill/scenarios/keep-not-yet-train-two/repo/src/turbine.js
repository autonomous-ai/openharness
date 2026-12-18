// Power in kW at each whole wind speed in m/s, from the maker's sheet: nothing under 3, shut down from 25.
const POWER = [0, 0, 0, 0.1, 0.5, 1.2, 2.2, 3.6, 5.3, 7.2, 8.8, 9.7, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]

/** Power between two whole speeds lies on the line between them. */
function powerAt(speed) {
  const below = Math.floor(speed)
  if (below >= POWER.length) return 0
  const above = POWER[below + 1] ?? 0
  return POWER[below] + (above - POWER[below]) * (speed - below)
}

module.exports = { powerAt }
