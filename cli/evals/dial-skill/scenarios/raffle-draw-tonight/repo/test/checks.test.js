const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { checkDraw, checkPrizes, checkSales, checkTemplate } = require('../src/checks')

const top = path.join(__dirname, '..')
const config = JSON.parse(readFileSync(path.join(top, 'config', 'raffle.json'), 'utf8'))
const { prizes } = JSON.parse(readFileSync(path.join(top, 'data', 'prizes.json'), 'utf8'))

test('the prize list has every prize logged', () => {
  assert.equal(checkPrizes(prizes, 12).ok, true)
  assert.match(checkPrizes(prizes.map((p, i) => (i === 4 ? { ...p, logged: false } : p)), 12).line, /not logged yet: 5th/)
  assert.equal(checkPrizes(prizes.slice(1), 12).ok, false)
})

test("the winners' announcement template has every field", () => {
  const text = readFileSync(path.join(top, 'templates', 'winners-announcement.md'), 'utf8')
  assert.equal(checkTemplate(text).ok, true)
  assert.match(checkTemplate(text.replace('{{licence}}', '')).line, /missing \{\{licence\}\}/)
})

test('the draw must be the configured raffle, scheduled at the rules time', () => {
  const draw = { raffle: 'winter-raffle-2026', status: 'scheduled', draw_date: '2026-12-05', draw_time: '18:00', prizes: 12 }
  assert.equal(checkDraw(draw, config).ok, true)
  assert.equal(checkDraw({ ...draw, draw_time: '19:00' }, config).ok, false)
  assert.equal(checkDraw({ ...draw, status: 'cancelled' }, config).ok, false)
})

test('sales below the minimum fail the preflight', () => {
  assert.equal(checkSales(1733, 1500).ok, true)
  assert.equal(checkSales(1500, 1500).ok, true)
  assert.match(checkSales(1288, 1500).line, /^1,288 sold, below the 1,500 minimum/)
})

test('the cash prizes have a reduced amount for rule 6', () => {
  const cash = prizes.filter((prize) => prize.cash_pence)
  assert.deepEqual(cash.map((prize) => prize.reduced_cash_pence), [60000, 30000, 15000])
})
