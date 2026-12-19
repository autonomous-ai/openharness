// What ice water and a rolling boil really are, the second at our height.
const ICE = 0
const BOIL = 99.1

/** The line through a probe's two readings: true = gain × shown + offset. */
export function fit(id, readings = {}) {
  const { ice, boil } = readings
  if (typeof ice !== 'number' || typeof boil !== 'number') {
    throw new Error(`${id} needs two readings in data/calibration.json, ice and boil: it has ${[ice === undefined ? '' : 'ice', boil === undefined ? '' : 'boil'].filter(Boolean).join() || 'none'}`)
  }
  const gain = (BOIL - ICE) / (boil - ice)
  return { gain, offset: ICE - gain * ice }
}

export function corrected(raw, { gain, offset }) {
  return gain * raw + offset
}
