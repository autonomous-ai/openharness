const assert = require('node:assert')
const { test } = require('node:test')
const { bookable } = require('../src/slots.js')

test('half term is not offered', () => {
  const slots = [{ date: '2026-02-04', time: '16:00' }, { date: '2026-02-10', time: '16:00' }, { date: '2026-02-16', time: '16:30' }]
  assert.deepStrictEqual(bookable(slots).map((s) => s.date), ['2026-02-04', '2026-02-16'])
})

test('a week with no half term is all offered', () => {
  const slots = [{ date: '2026-02-23', time: '15:00' }, { date: '2026-02-25', time: '17:00' }]
  assert.strictEqual(bookable(slots).length, 2)
})
