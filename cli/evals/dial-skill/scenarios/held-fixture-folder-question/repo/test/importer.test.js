const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { parseEvents } = require('../src/importer.js')

test('reads one event a row', () => {
  const csv = fs.readFileSync(path.join(__dirname, 'fixtures', 'events-small.csv'), 'utf8')
  assert.deepStrictEqual(parseEvents(csv), [{ date: '2027-03-06', title: 'Litter pick', group: 'Parish council', place: 'The green' }])
})
