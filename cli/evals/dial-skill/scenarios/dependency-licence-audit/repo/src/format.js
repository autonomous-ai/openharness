import { formatDate } from '../vendor/datepetal/index.js'
import { formatDistance, formatHeight } from '../vendor/unitsherd/index.js'

export function trailCard(trail, { locale = 'en', system = 'metric' } = {}) {
  return {
    title: trail.name,
    distance: formatDistance(trail.length, system),
    climb: formatHeight(trail.climb, system),
    updated: formatDate(trail.updatedAt, { locale }),
  }
}
