const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const titles = require('../data/titles.json')
const { shopPage } = require('../src/shop')

const build = join(__dirname, '..', 'build')
mkdirSync(build, { recursive: true })
writeFileSync(join(build, 'shop.html'), shopPage(titles))
console.log(`Built build/shop.html: ${titles.length} titles`)
