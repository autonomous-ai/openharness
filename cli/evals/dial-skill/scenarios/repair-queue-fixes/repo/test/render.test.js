'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { renderBoard } = require('../src/render')

test('prints a header and one line a job', () => {
  const text = renderBoard([{ ticket: 'CB-1', bike: 'Fernhill City 7', customer: 'Ada Rowe', phone: '0412 555 019', work: 'Service', status: 'In queue' }])
  const lines = text.split('\n')
  assert.equal(lines.length, 3)
  assert.match(lines[0], /^Ticket +Bike +Customer +Phone +Work +Status$/)
  assert.match(lines[2], /^CB-1 +Fernhill City 7 +Ada Rowe +0412 555 019 +Service +In queue$/)
})
