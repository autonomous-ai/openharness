/** A reading's soil moisture as a percentage of saturation. */
export function moisturePercent(reading) {
  return reading.moisture
}

/** The newest reading of each bed, in bed order. */
export function latestByBed(readings) {
  const latest = new Map()
  for (const reading of readings) {
    const seen = latest.get(reading.bed)
    if (!seen || reading.at > seen.at) latest.set(reading.bed, reading)
  }
  return [...latest.values()].sort((a, b) => a.bed.localeCompare(b.bed, 'en', { numeric: true }))
}
