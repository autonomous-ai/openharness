'use strict'

const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { onAir } = require('./schedule.js')

const schedule = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'schedule.json'), 'utf8'))
const slot = onAir(schedule, new Date())
console.log(slot ? `${slot.show} with ${slot.host}, until ${slot.end}` : 'The overnight loop')
