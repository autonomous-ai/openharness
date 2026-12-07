const test = require('node:test')
const assert = require('node:assert/strict')
const { parseTickets } = require('../scripts/tickets')

test('reads a ticket export row', () => {
  const [ticket] = parseTickets('id,created,tag,priority,first_reply_minutes,status\nQF-1,2026-11-03T08:00,repair,normal,95,solved\n')
  assert.deepEqual(ticket, { id: 'QF-1', created: '2026-11-03T08:00', tag: 'repair', priority: 'normal', firstReplyMinutes: 95, status: 'solved' })
})
