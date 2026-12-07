const assert = require('node:assert/strict')
const { test } = require('node:test')
const { ticketRows } = require('../src/tickets')

test('writes what was paid in pounds, a free seat as 0.00', () => {
  const rows = ticketRows([{ name: 'A', seat: 'A1', tier: 'standard', paid_pence: 1800 }, { name: 'B', seat: 'A2', tier: 'member', paid_pence: 0 }])
  assert.deepEqual(rows.map(({ paid_gbp }) => paid_gbp), ['18.00', '0.00'])
})
