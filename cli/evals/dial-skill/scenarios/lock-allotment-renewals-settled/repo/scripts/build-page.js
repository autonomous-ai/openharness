const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { loadSociety, renewalPage } = require('../src/renewals')

const out = join(__dirname, '..', 'site')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'renewals.html'), renewalPage(loadSociety()))
console.log('wrote site/renewals.html')
