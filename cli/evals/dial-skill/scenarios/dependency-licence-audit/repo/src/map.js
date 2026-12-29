import { createMap } from '../vendor/@tilebracken/maps/index.js'

const TRAIL_PAINT = { color: '#c2410c', width: 3 }

// The key is public and restricted to our origins in the Tilebracken console, so the page may carry it.
export function trailMap(element, { key, style = 'outdoors-v3' }) {
  const map = createMap(element, { key, style, center: [8.25, 61.5], zoom: 9 })
  return {
    map,
    showTrail(trail) {
      map.addLine(`trail-${trail.id}`, trail.points.map(({ lon, lat }) => [lon, lat]), TRAIL_PAINT)
      const [first] = trail.points
      if (first) map.setView([first.lon, first.lat], 12)
    },
  }
}
