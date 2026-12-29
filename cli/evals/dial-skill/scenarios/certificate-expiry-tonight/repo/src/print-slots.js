'use strict'

const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { freeSlots } = require('./slots.js')

const clinicians = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'clinicians.json'), 'utf8'))
for (const slot of freeSlots(clinicians, new Date(), 14)) console.log(`${slot.date} ${slot.time}  ${slot.name} (${slot.role})`)
