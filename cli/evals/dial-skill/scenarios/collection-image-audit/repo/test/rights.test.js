'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { parseCsv } = require('../src/csv')
const { expiredRecords, unknownRights } = require('../src/rights')

const register = parseCsv([
  'rights_id,holder,expires,notes',
  'OWN,Us,,',
  'LIC-A,"Someone, Ltd",2026-03-31,"Says ""hello"", twice"',
].join('\n'))

const record = (accession, rights, published = true) => ({ accession, rights, published })

test('parses quoted cells with commas and doubled quotes', () => {
  assert.equal(register[1].holder, 'Someone, Ltd')
  assert.equal(register[1].notes, 'Says "hello", twice')
})

test('a licence runs through its expiry date', () => {
  const records = [record('A.1', 'LIC-A'), record('A.2', 'OWN')]
  assert.equal(expiredRecords(records, register, '2026-03-31').length, 0)
  assert.deepEqual(expiredRecords(records, register, '2026-04-01').map(({ record }) => record.accession), ['A.1'])
})

test('an unpublished record is never listed', () => {
  assert.equal(expiredRecords([record('A.1', 'LIC-A', false)], register, '2027-01-01').length, 0)
})

test('lists rights ids the register does not hold', () => {
  assert.deepEqual(unknownRights([record('A.3', 'NOPE'), record('A.4', 'OWN')], register).map((r) => r.accession), ['A.3'])
})
