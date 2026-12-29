import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { kmOf } from '../src/distance.js'
import { trailsPage } from '../src/pages.js'

const top = join(import.meta.dirname, '..')
const read = (name) => JSON.parse(readFileSync(join(top, 'data', name), 'utf8'))
const trails = read('trails.json')
const places = read('places.json')
mkdirSync(join(top, 'build'), { recursive: true })
writeFileSync(join(top, 'build', 'map.json'), `${JSON.stringify({ trails, places }, null, 2)}\n`)
writeFileSync(join(top, 'build', 'trails.html'), trailsPage(trails))
for (const { name, points } of trails) console.log(`${name.padEnd(14)} ${points.length} points, ${kmOf(points).toFixed(1)} km`)
console.log(`${places.length} places`)
