// Writes dist/search-records.json from data/places.json, which Findsedge's GitHub app builds the index from.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { records, unindexed } from './records.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const places = JSON.parse(readFileSync(join(ROOT, 'data', 'places.json'), 'utf8'))
const left = unindexed(places)
if (left.length > 0) {
  console.error(`Places with no slug, name or parish: ${left.join(', ')}`)
  process.exitCode = 1
} else {
  mkdirSync(join(ROOT, 'dist'), { recursive: true })
  writeFileSync(join(ROOT, 'dist', 'search-records.json'), `${JSON.stringify(records(places), null, 2)}\n`)
  console.log(`Built ${places.length} search records, every place in`)
}
