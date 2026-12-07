// npm run build: site/tables.md and a page per walk in site/routes/, from data/routes/ and config/site.json.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { routePage, tables } from '../src/site.js'

const config = JSON.parse(readFileSync('config/site.json', 'utf8'))
const env = existsSync('.env') ? readFileSync('.env', 'utf8') : ''
const mapKey = process.env.CONTOURLING_KEY ?? /^CONTOURLING_KEY=(.*)$/m.exec(env)?.[1]?.trim() ?? ''
const routes = readdirSync('data/routes').filter((file) => file.endsWith('.json')).sort()
  .map((file) => JSON.parse(readFileSync(`data/routes/${file}`, 'utf8')))

writeFileSync('site/tables.md', tables(routes))
for (const route of routes) writeFileSync(`site/routes/${route.slug}.html`, routePage(route, { mapStyle: config.mapStyle, mapKey }))
console.log(`Built site/tables.md and ${routes.length} route pages.`)
