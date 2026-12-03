// Builds build/records.json from the catalog, for `skimvole index push` (npm run reindex).
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { toRecords } = require('../src/records')

const top = join(__dirname, '..')
const records = toRecords(JSON.parse(readFileSync(join(top, 'data', 'products.json'), 'utf8')))
mkdirSync(join(top, 'build'), { recursive: true })
writeFileSync(join(top, 'build', 'records.json'), `${JSON.stringify(records, null, 2)}\n`)
console.log(`Built ${records.length} records from data/products.json`)
