'use strict'

// Prints the board from the recorded Spokewhit jobs, as the workshop screen would have shown it when they were fetched.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { buildBoard } = require('../src/board')
const { renderBoard } = require('../src/render')

const page = JSON.parse(readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'spokewhit', 'jobs.json'), 'utf8'))
console.log(renderBoard(buildBoard(page.data, new Date(page.fetched_at))))
