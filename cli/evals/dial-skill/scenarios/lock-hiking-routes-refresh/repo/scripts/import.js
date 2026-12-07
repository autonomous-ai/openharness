// npm run import -- <file.gpx>...: each walk into data/routes/<file name>.json, which the site is built from.
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { parseGpx } from '../src/gpx.js'

const files = process.argv.slice(2)
if (files.length === 0) {
  console.error('Usage: npm run import -- <file.gpx>...')
  process.exit(1)
}
for (const file of files) {
  const slug = basename(file, '.gpx')
  const { name, points } = parseGpx(readFileSync(file, 'utf8'))
  writeFileSync(`data/routes/${slug}.json`, `${JSON.stringify({ slug, name, points })}\n`)
  console.log(`${file}: ${name}, ${points.length} points -> data/routes/${slug}.json`)
}
