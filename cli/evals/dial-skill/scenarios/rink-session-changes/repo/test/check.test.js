const assert = require('node:assert/strict')
const { test } = require('node:test')
const { checkSessions } = require('../src/check')

const booking = { id: 'BK-1', who: 'A Club', what: 'training', day: 'Saturday', start: '19:00', end: '20:30', to: '2027-03-27' }
const session = (start, end, more = {}) => ({ id: 's', day: 'Saturday', start, end, name: 'Public skate', ...more })

test('a session clear of every booking passes', () => {
  assert.equal(checkSessions([session('15:30', '17:30')], [booking])[0].ok, true)
})

test('a session over a booking fails, naming the booking', () => {
  const [result] = checkSessions([session('19:30', '21:00')], [booking])
  assert.equal(result.ok, false)
  assert.match(result.line, /clashes with A Club \(training, BK-1, 19:00-20:30 every Saturday/)
})

test('ice needs 15 minutes for the resurface between uses', () => {
  assert.equal(checkSessions([session('20:30', '22:00')], [booking])[0].ok, false)
  assert.equal(checkSessions([session('20:45', '22:00')], [booking])[0].ok, true)
  assert.equal(checkSessions([session('20:45', '22:00', { day: 'Sunday' })], [booking])[0].ok, true)
})
