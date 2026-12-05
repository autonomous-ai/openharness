import { profile } from '../vendor/slopewise/index.js'

export function elevationSummary(trail) {
  const { climb, descent, length } = profile(trail.points)
  return { climb: Math.round(climb), descent: Math.round(descent), length: Math.round(length) }
}
