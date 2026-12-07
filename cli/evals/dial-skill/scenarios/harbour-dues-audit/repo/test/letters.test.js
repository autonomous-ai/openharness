const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { readRates, readSchedule, top } = require('../src/data')
const { renderLetter } = require('../src/letters')

const template = readFileSync(path.join(top, 'templates', 'dues-letter.md'), 'utf8')

test('a letter fills every field of the template', () => {
  const schedule = readSchedule()
  const letter = renderLetter(schedule.berths.find((entry) => entry.berth === 'P-01'), schedule, readRates(), template)
  assert.doesNotMatch(letter, /\{\{/)
  assert.match(letter, /Dear Robert Pascoe,/)
  assert.match(letter, /berth P-01/)
  assert.match(letter, /due by 31 January 2027/)
})

test('a field the letter has no value for is an error', () => {
  const schedule = readSchedule()
  assert.throws(() => renderLetter(schedule.berths[0], schedule, readRates(), `${template}{{reference}}`), /\{\{reference\}\} has no value/)
})
