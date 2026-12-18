const assert = require('node:assert/strict')
const { test } = require('node:test')
const { board } = require('../src/board')

test('a station has a line with where the wind is from', () => {
  const shown = board([{ id: 'ridge', name: 'Ridge', height: 240, gateway: 'FG-9' }], { ridge: { from: 'NW', mph: 12, gust: 20, minutesAgo: 2 } })
  assert.equal(shown.split('\n').length, 1)
  assert.match(shown, /^Ridge.*\bNW\b.*\b12\b.*\b20\b/)
})
