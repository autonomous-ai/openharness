'use strict'

// Prints the rehearsal reminder from the recorded Choirlintel rehearsals and library, as on the evening they were fetched.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { reminderFor } = require('../src/reminder')

const read = (name) => JSON.parse(readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'choirlintel', name), 'utf8'))
const rehearsals = read('rehearsals.json')
console.log(reminderFor(rehearsals.data, read('library.json').data, new Date(rehearsals.fetched_at)) ?? 'No rehearsal this week.')
