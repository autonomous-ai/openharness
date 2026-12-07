'use strict'

const queue = require('../data/holds-queue.json')
const { holdSlip } = require('../src/labels')

for (const hold of queue.holds.filter((one) => one.status === 'ready')) {
  console.log(holdSlip(hold))
  console.log('-'.repeat(32))
}
