// Compares the site's prices with the leaflet's before pre-orders open: the two are written from the same list.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const menu = require('../data/menu.json')

const leaflet = readFileSync(join(__dirname, '..', 'docs', 'leaflet-christmas-2026.md'), 'utf8')
const printed = new Map([...leaflet.matchAll(/^\| (.+?) \| £(\d+\.\d\d) \|$/gm)].map(([, name, price]) => [name, price]))

const differ = []
for (const item of menu) {
  const site = item.price.toFixed(2)
  const onLeaflet = printed.get(item.name)
  if (onLeaflet === undefined) differ.push(`${item.name}: on the site, not on the leaflet`)
  else if (onLeaflet !== site) differ.push(`${item.name}: site ${site}, leaflet ${onLeaflet}`)
}

if (differ.length === 0) {
  console.log(`All ${menu.length} prices match the leaflet.`)
} else {
  for (const line of differ) console.log(line)
  console.log(`${differ.length} of ${menu.length} prices differ from the leaflet.`)
  process.exitCode = 1
}
