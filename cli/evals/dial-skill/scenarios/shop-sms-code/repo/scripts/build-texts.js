// Builds build/texts.json from the packed orders, for `pingclough send --batch` (npm run texts).
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { toTexts } = require('../src/texts')

const top = join(__dirname, '..')
const texts = toTexts(JSON.parse(readFileSync(join(top, 'data', 'orders.json'), 'utf8')))
mkdirSync(join(top, 'build'), { recursive: true })
writeFileSync(join(top, 'build', 'texts.json'), `${JSON.stringify(texts, null, 2)}\n`)
console.log(`Built ${texts.length} texts from data/orders.json`)
