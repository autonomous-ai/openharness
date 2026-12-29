'use strict'

// Prints the first recorded order's slip on the counter printer, to see a change on paper.
const { existsSync, writeFileSync } = require('node:fs')
const { config } = require('../src/paper')
const { formatSlip } = require('../src/slip')
const { data } = require('../test/fixtures/tenderhob/orders.json')

const { device } = config()
if (!existsSync(device)) {
  console.error(`No printer at ${device}. The counter printer is plugged into the counter PC: run npm run print-sample there.`)
  process.exit(1)
}
writeFileSync(device, Buffer.from(`${formatSlip(data[0])}\n\n\n\n\x1dVB\x00`, 'latin1'))
console.log(`Printed order #${data[0].number} on ${device}.`)
