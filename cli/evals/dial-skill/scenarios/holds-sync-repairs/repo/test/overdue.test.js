'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { daysOverdue, overdueLoans } = require('../src/overdue')

// A loan is due by closing on its due date. The overdue list told a patron on 4 Dec that a book due 3 Dec was two
// days late.
test('is not overdue on its due date', () => {
  assert.equal(daysOverdue('2026-12-03', new Date('2026-12-03T15:00:00Z')), 0)
})

test('is one day overdue the day after its due date', () => {
  assert.equal(daysOverdue('2026-12-03', new Date('2026-12-04T10:00:00Z')), 1)
})

test('counts a week late as seven days', () => {
  assert.equal(daysOverdue('2026-11-27', new Date('2026-12-04T10:00:00Z')), 7)
})

test('lists the loans past due, most overdue first', () => {
  const loans = [
    { title: 'A', due_date: '2026-12-03' },
    { title: 'B', due_date: '2026-11-27' },
    { title: 'C', due_date: '2026-12-11' },
  ]
  assert.deepEqual(overdueLoans(loans, new Date('2026-12-04T10:00:00Z')).map((loan) => loan.title), ['B', 'A'])
})
