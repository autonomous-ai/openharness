const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { yearlyKwh } = require('../src/estimate')

const data = join(__dirname, '..', 'data')
const sites = JSON.parse(readFileSync(join(data, 'sites.json'), 'utf8'))
const [id] = process.argv.slice(2)
if (!Object.hasOwn(sites, id ?? '')) {
  console.error(`Which site? ${Object.keys(sites).join(', ')}`)
  process.exit(2)
}
const file = join(data, 'wind', `${id}.json`)
if (!existsSync(file)) {
  console.error(`no wind history for ${id}: data/wind/${id}.json is missing (docs/zephyrknowe.md)`)
  process.exit(1)
}
const { name, hub } = sites[id]
const kwh = yearlyKwh(JSON.parse(readFileSync(file, 'utf8')), hub)
const shown = Math.round(kwh)
console.log(`${name}, hub at ${hub} m: ${shown.toLocaleString('en-GB')} kWh a year`)
