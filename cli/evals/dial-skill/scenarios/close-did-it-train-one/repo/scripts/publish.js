import { spawnSync } from 'node:child_process'
import { notAgreed } from '../src/route.js'
import { data, hasRoute, RACES, routeFile } from './data.js'

const [race] = process.argv.slice(2)
if (!hasRoute(race)) {
  console.error(`Usage: npm run publish -- <${RACES.join('|')}>`)
  process.exit(2)
}
const waiting = notAgreed(data(`routes/${race}`), data('land'))
if (waiting.length > 0) {
  for (const { name, owner } of waiting) console.error(`Not published: the ${race} crosses ${name}, and ${owner} has not agreed this year (docs/land.md).`)
  process.exit(1)
}
process.exit(spawnSync('osmundrake', ['routes', 'publish', routeFile(race)], { stdio: 'inherit' }).status ?? 1)
