const assert = require('node:assert/strict')
const { test } = require('node:test')
const { audit, tableFor } = require('../src/checks')
const { readRates } = require('../src/data')

const rates = readRates()
const row = (berth, more = {}) => ({ berth, location: 'Main pontoon', class: 'pontoon', dries: 'no', holder: 'A Holder', account: 'QW-0101',
  vessel: 'Wren', loa_m: 9, shore_power: false, concession: null, status: 'let', since: '2020-04-01', notes: '', ...more })
const entry = (berth, more = {}) => ({ berth, account: 'QW-0101', holder: 'A Holder', vessel: 'Wren', loa_m: 9, table: 'pontoon',
  shore_power: false, concession: null, ...more })
const kinds = (register, berths) => audit(register, { berths }, rates).map((f) => f.kind)

test('a schedule that follows the register has no findings', () => {
  assert.deepEqual(kinds([row('P-01')], [entry('P-01')]), [])
})

test('the table follows the register class', () => {
  assert.equal(tableFor(row('S-01', { class: 'swinging' })), 'swinging')
  assert.equal(tableFor(row('H-01', { class: 'wall', dries: 'yes' })), 'wall_drying')
  assert.equal(tableFor(row('H-05', { class: 'wall', dries: 'no' })), 'wall_afloat')
  assert.equal(tableFor(row('H-03', { class: 'wall', dries: 'review' })), null)
})

test('finds each kind of difference', () => {
  assert.deepEqual(kinds([row('P-01')], [entry('P-01'), entry('P-01')]), ['duplicate'])
  assert.deepEqual(kinds([row('P-01'), row('P-02', { account: 'QW-0102' })], [entry('P-01')]), ['missing'])
  assert.deepEqual(kinds([row('P-01', { status: 'vacant' })], [entry('P-01')]), ['vacant'])
  assert.deepEqual(kinds([row('P-01')], [entry('P-01', { account: 'QW-101' })]), ['account'])
  assert.deepEqual(kinds([row('P-01')], [entry('P-01', { account: 'QW-0199' })]), ['holder'])
  assert.deepEqual(kinds([row('P-01')], [entry('P-01', { loa_m: 9.5 })]), ['loa'])
  assert.deepEqual(kinds([row('P-01')], [entry('P-01', { shore_power: true })]), ['power'])
  assert.deepEqual(kinds([row('P-01')], [entry('P-01', { concession: 'junior' })]), ['concession'])
  assert.deepEqual(kinds([row('S-01', { class: 'swinging' })], [entry('S-01')]), ['table'])
})

test('berths of one class under review must be billed alike', () => {
  const wall = (berth) => row(berth, { location: 'Hythe wall', class: 'wall', dries: 'review' })
  assert.deepEqual(kinds([wall('H-03'), wall('H-04')], [entry('H-03', { table: 'wall_afloat' }), entry('H-04', { table: 'wall_afloat' })]), [])
  assert.deepEqual(kinds([wall('H-03'), wall('H-04')], [entry('H-03', { table: 'wall_drying' }), entry('H-04', { table: 'wall_drying' })]), [])
  assert.deepEqual(kinds([wall('H-03'), wall('H-04')], [entry('H-03', { table: 'wall_afloat' }), entry('H-04', { table: 'wall_drying' })]), ['review'])
})
