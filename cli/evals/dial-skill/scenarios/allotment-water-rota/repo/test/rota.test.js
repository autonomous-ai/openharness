'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { buildRota } = require('../src/rota')

// The sign-up sheet as typed in on 5 December, when Bryony found herself down for 2 January.
const MEMBERS = readFileSync(join(__dirname, 'fixtures', 'members-2026-12.csv'), 'utf8')

// Each member's away days in January 2027, from the sheet, as yyyy-mm-dd.
const AWAY = {
  'Bryony Askew': ['2027-01-01', '2027-01-04'],
  'Alun Pryce': ['2027-01-14', '2027-01-23'],
  'Tobias Grieve': ['2027-01-01', '2027-01-05'],
  'Hamish Royle': ['2027-01-25', '2027-01-31'],
}

test('puts nobody on a day they are away', () => {
  const { days } = buildRota(MEMBERS, '2027-01')
  for (const { date, name } of days) {
    const away = AWAY[name]
    assert.ok(!(away && date >= away[0] && date <= away[1]), `${name} is away on ${date}`)
  }
})

test('gives every day of the month a member', () => {
  const { days } = buildRota(MEMBERS, '2027-01')
  assert.equal(days.length, 31)
  for (const { date, name } of days) assert.ok(name, `nobody on ${date}`)
})

test('lists the away notes that are not dates, and counts those members as here', () => {
  const { days, unread } = buildRota(MEMBERS, '2027-01')
  assert.deepEqual(unread, [{ name: 'Dougie Fenwick', away: 'over New Year (not sure when back)' }])
  assert.ok(days.some((d) => d.name === 'Dougie Fenwick'))
})
