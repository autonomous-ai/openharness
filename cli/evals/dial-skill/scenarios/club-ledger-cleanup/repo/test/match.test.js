const assert = require('node:assert/strict')
const { test } = require('node:test')
const { reconcile } = require('../src/match')

const pay = (id, more = {}) => ({ id, created: '2026-10-01', member: 'M-1', name: 'A Member', category: 'subscription',
  description: '2026-27 senior subscription', amount_pence: 18000, fee_pence: 272, status: 'succeeded', ...more })
const row = (ref, more = {}) => ({ date: '2026-10-01', ref, member: 'M-1', description: '2026-27 senior subscription', fund: 'subs', amount: '180.00', ...more })
const fees = row('', { member: '', description: 'Tallyhythe fees October', fund: 'fees', amount: '-2.72', date: '2026-10-31' })
const kinds = (payments, ledger) => reconcile(payments, ledger).findings.map((f) => f.kind)

test('a ledger that matches Tallyhythe has nothing to put right', () => {
  assert.deepEqual(kinds([pay('pay_a')], [row('pay_a'), fees]), [])
})

test('finds each kind of difference', () => {
  assert.deepEqual(kinds([pay('pay_a')], [fees]), ['missing'])
  assert.deepEqual(kinds([pay('pay_a')], [row('pay_a'), row('pay_a'), fees]), ['duplicate'])
  assert.deepEqual(kinds([pay('pay_a')], [row('pay_a', { amount: '18.00' }), fees]), ['amount'])
  assert.deepEqual(kinds([pay('pay_a')], [row('pay_a', { fund: 'boat_fund' }), fees]), ['fund'])
  assert.deepEqual(kinds([pay('pay_a')], [row(''), fees]), ['no ref'])
  assert.deepEqual(kinds([pay('pay_a')], [row('pay_b'), fees]), ['ref'])
  assert.deepEqual(kinds([pay('pay_a', { status: 'failed', fee_pence: 0 })], [row('pay_a')]), ['failed'])
  assert.deepEqual(kinds([pay('pay_a')], [row('pay_a')]), ['fees'])
})

test('a refunded payment needs its refund row', () => {
  const refunded = pay('pay_a', { status: 'refunded', refunded: '2026-10-05', refund_reason: 'event cancelled' })
  assert.deepEqual(kinds([refunded], [row('pay_a'), fees]), ['refund'])
  assert.deepEqual(kinds([refunded], [row('pay_a'), row('pay_a', { amount: '-180.00', date: '2026-10-05' }), fees]), [])
})

test('a subscription paid twice is for the treasurer, not booked as missing', () => {
  const twice = [pay('pay_a'), pay('pay_b', { created: '2026-10-03' })]
  const { findings } = reconcile(twice, [row('pay_a'), { ...fees, amount: '-5.44' }])
  assert.deepEqual(findings.map((f) => f.kind), ['double'])
  assert.match(findings[0].line, /treasurer's decision/)
})

test('cash is noted, not matched', () => {
  const { findings, notes } = reconcile([], [row('cash', { fund: 'kit', amount: '32.00' })])
  assert.deepEqual(findings, [])
  assert.equal(notes.length, 1)
})
