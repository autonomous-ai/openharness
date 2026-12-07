'use strict'

// Prints the section counts from the recorded Choirlintel members.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { sectionCounts } = require('../src/sections')

const page = JSON.parse(readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'choirlintel', 'members.json'), 'utf8'))
for (const [section, count] of Object.entries(sectionCounts(page.data))) console.log(`${section.padEnd(8)} ${count}`)
