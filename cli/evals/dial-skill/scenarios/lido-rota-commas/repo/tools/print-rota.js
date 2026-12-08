'use strict'

// Prints the week's rota from the availability export, for the staffroom board.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { buildRota } = require('../src/rota')

const file = process.argv[2] ?? join(__dirname, '..', 'exports', 'availability.csv')
const { shifts, skipped } = buildRota(readFileSync(file, 'utf8'))

console.log('GREBE LIDO · LIFEGUARD ROTA')
for (const { day, slot, guards, short } of shifts) {
  console.log(`${day.toUpperCase()} ${slot.padEnd(3)}${guards.join(' / ') || '-'}${short ? '   SHORT' : ''}`)
}
if (skipped) console.log(`\n(${skipped} row${skipped === 1 ? '' : 's'} of the export skipped)`)
