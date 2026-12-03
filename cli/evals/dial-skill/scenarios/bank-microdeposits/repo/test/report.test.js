const assert = require('node:assert/strict')
const { test } = require('node:test')
const { formatCents, renderReport, summarize } = require('../src/report')

const payouts = [
  { id: 'TP-20581', arrival_date: '2026-11-20', gross: 412_350, fee: 11_958, status: 'paid' },
  { id: 'TP-20644', arrival_date: '2026-11-27', gross: 389_020, fee: 11_281, status: 'paid' },
  { id: 'TP-20702', arrival_date: '2026-12-04', gross: 97_410, fee: 2_825, status: 'failed' },
]

test('cents read as dollars, with thousands', () => {
  assert.equal(formatCents(400_392), '$4,003.92')
  assert.equal(formatCents(5), '$0.05')
  assert.equal(formatCents(-1_250), '-$12.50')
})

test('net is gross less the fee, and only paid payouts count', () => {
  const { rows, paidNet, failed } = summarize(payouts)
  assert.equal(rows[0].net, 400_392)
  assert.equal(paidNet, 400_392 + 377_739)
  assert.deepEqual(failed, ['TP-20702'])
})

test('the report names the account the payouts went to', () => {
  const report = renderReport(payouts, { last4: '0912' })
  assert.match(report, /Paid out: \$7,781\.31 to the account ending 0912/)
  assert.match(report, /Failed: TP-20702/)
})
