'use strict'

const { execFileSync } = require('node:child_process')
const { boardOf } = require('../src/statusPage')

// Lockspinney's notices come on stderr, passed on so whoever prints the board sees them.
const { data } = JSON.parse(execFileSync('lockspinney', ['lockers', 'list', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }))

for (const [site, name] of [['station-yard', 'Station Yard'], ['market-hall', 'Market Hall']]) {
  console.log(name)
  for (const row of boardOf(data, site)) console.log(`  ${row.number}  ${row.label}`)
}
