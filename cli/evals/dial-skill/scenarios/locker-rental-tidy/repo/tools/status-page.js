'use strict'

const { data } = require('../test/fixtures/lockers.json')
const { boardOf } = require('../src/statusPage')

for (const [site, name] of [['station-yard', 'Station Yard'], ['market-hall', 'Market Hall']]) {
  console.log(name)
  for (const row of boardOf(data, site)) console.log(`  ${row.number}  ${row.label}`)
}
