const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { loadPlans } = require('../src/plans')
const { membershipPage } = require('../src/page')

const out = join(__dirname, '..', 'site')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'membership.html'), membershipPage(loadPlans()))
console.log('wrote site/membership.html')
