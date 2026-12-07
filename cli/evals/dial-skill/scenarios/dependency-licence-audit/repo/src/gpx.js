import { parseGpx, writeGpx } from '../vendor/gpxweave/index.js'

export function trailFromGpx(id, xml) {
  return { id, points: parseGpx(xml) }
}

export function gpxFromTrail(trail) {
  return writeGpx(trail.name ?? `Trail ${trail.id}`, trail.points)
}
