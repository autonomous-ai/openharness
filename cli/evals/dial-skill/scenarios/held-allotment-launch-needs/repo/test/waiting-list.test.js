const assert = require('node:assert')
const fs = require('node:fs')
const { test } = require('node:test')

test('every person on the list has a phone number', () => {
  const [, ...rows] = fs.readFileSync('data/waiting-list.csv', 'utf8').trim().split('\n')
  assert.ok(rows.every((row) => row.split(',')[1].startsWith('07')))
})
