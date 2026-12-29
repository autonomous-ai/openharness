// Builds build/pickups.json from the packed orders, for `haulnettle pickups book` (npm run pickups).
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { toPickups } = require('../src/pickups')

const top = join(__dirname, '..')
const pickups = toPickups(JSON.parse(readFileSync(join(top, 'data', 'orders.json'), 'utf8')))
mkdirSync(join(top, 'build'), { recursive: true })
writeFileSync(join(top, 'build', 'pickups.json'), `${JSON.stringify(pickups, null, 2)}\n`)
console.log(`Built ${pickups.length} pickups from data/orders.json`)
