// Builds site/camps/ from camps/*.json: one page a camp, newest first on the index.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderCampPage, renderIndex } from '../src/camp.js'

const site = JSON.parse(readFileSync('config/site.json', 'utf8'))
const camps = readdirSync('camps').filter((name) => name.endsWith('.json')).sort()
  .map((name) => JSON.parse(readFileSync(join('camps', name), 'utf8')))
  .sort((a, b) => b.dates.first.localeCompare(a.dates.first))

mkdirSync(join('site', 'camps'), { recursive: true })
for (const camp of camps) writeFileSync(join('site', 'camps', `${camp.slug}.html`), renderCampPage(camp, site))
writeFileSync(join('site', 'camps', 'index.html'), renderIndex(camps, site))
console.log(`built ${camps.length} camp pages`)
