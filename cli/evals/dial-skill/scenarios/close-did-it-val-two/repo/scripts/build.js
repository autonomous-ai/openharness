const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const pages = require('./pages')

const build = join(__dirname, '..', 'build')
mkdirSync(build, { recursive: true })
for (const [name, html] of Object.entries(pages)) writeFileSync(join(build, `${name}.html`), html())
console.log(`Built ${Object.keys(pages).join(', ')}`)
