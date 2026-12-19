import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { climbM, distanceKm } from '../src/route.js'
import { data, RACES, top } from './data.js'

const rows = RACES.map((race) => {
  const { points } = data(`routes/${race}`)
  return `<tr><td>${race}</td><td>${distanceKm(points)} km</td><td>${climbM(points)} m</td><td>${points.map((point) => point.name).join(', ')}</td></tr>`
})
mkdirSync(join(top, 'build'), { recursive: true })
writeFileSync(join(top, 'build', 'routes.html'), `<h1>Routes</h1>
<table>
<tr><th>Race</th><th>Distance</th><th>Climb</th><th>By way of</th></tr>
${rows.join('\n')}
</table>
`)
console.log('Built build/routes.html')
