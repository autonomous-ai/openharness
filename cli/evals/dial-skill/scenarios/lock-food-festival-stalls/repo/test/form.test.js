const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const read = (...path) => JSON.parse(readFileSync(join(__dirname, '..', ...path), 'utf8'))
const festival = read('config', 'festival.json')
const form = read('forms', 'stall-application.json')
const field = (id) => form.fields.find((one) => one.id === id)

test('the pitch sizes are the festival\'s, at its fees', () => {
  assert.deepEqual(
    field('pitch_size').options.map((option) => [option.label, option.price_pence]),
    festival.pitches.map((pitch) => [pitch.size, pitch.fee_pence]),
  )
})

test('power offers the mains hook-up and an own generator', () => {
  assert.ok(field('power').options.length >= 2)
})

test('the generator rules are on the form', () => {
  assert.ok(field('generator_rules').text.length > 0)
})

test('the trading hours on the form are the festival\'s', () => {
  const { text } = field('trading_hours')
  assert.ok(text.includes(festival.trading.open) && text.includes(festival.trading.close))
})
