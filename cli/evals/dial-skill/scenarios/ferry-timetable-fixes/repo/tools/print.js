'use strict'

// Prints the timetable from the recorded Tidewhelk feed, as it stood when it was fetched.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { buildDays } = require('../src/timetable')
const { renderDays } = require('../src/render')

const feed = JSON.parse(readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'tidewhelk', 'sailings.json'), 'utf8'))
console.log(renderDays(buildDays(feed.sailings)))
