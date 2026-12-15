import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { menuPage, tillMenu, unset } from './menu.js'

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))
const reopening = read('data/reopening.json')
const missing = unset(reopening)
if (missing.length > 0) {
  console.error(`Not set yet in data/reopening.json: ${missing.join(', ')}. See docs/reopening.md.`)
  process.exit(1)
}
const till = tillMenu(read('data/menu.json'), reopening)
mkdirSync(new URL('../build/', import.meta.url), { recursive: true })
writeFileSync(new URL('../build/till-menu.json', import.meta.url), `${JSON.stringify(till, null, 2)}\n`)
writeFileSync(new URL('../build/menu.html', import.meta.url), menuPage(till))
console.log(`Built the menu from ${till.from}: build/menu.html and build/till-menu.json.`)
