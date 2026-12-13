'use strict'

// Runs all day on the counter PC (node --env-file=.env src/bridge.js): prints each click-and-collect order's slip as
// Tenderhob says it is ready.
const { openSync, writeSync } = require('node:fs')
const { config } = require('./paper')
const { formatSlip } = require('./slip')
const { readyOrders } = require('./tenderhob')

const POLL_MS = 15_000
// Feed four lines past the slip, then cut (ESC/POS: GS V 66 n).
const CUT = Buffer.from([0x0a, 0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00])

let since = new Date()

async function tick() {
  const orders = await readyOrders(since)
  const printer = openSync(config().device, 'w')
  for (const order of orders) {
    writeSync(printer, Buffer.from(`${formatSlip(order)}\n`, 'latin1'))
    writeSync(printer, CUT)
    since = new Date(order.updated_at)
  }
}

setInterval(() => tick().catch((error) => console.error(error.message)), POLL_MS)
