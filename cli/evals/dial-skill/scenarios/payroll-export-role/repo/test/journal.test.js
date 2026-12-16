const assert = require('node:assert/strict')
const { test } = require('node:test')
const { parseCsv, toCsv, toJournal } = require('../src/journal')

const EXPORT = `employee,gross,tax,employee_ni,employer_ni,pension,net
Bea Lunt,1850.00,161.40,62.08,140.12,55.50,1571.02
Kofi Asare,1420.50,75.50,27.64,80.85,42.62,1274.74
`

test('the journal balances', () => {
  const journal = toJournal(parseCsv(EXPORT))
  const debits = journal.reduce((total, line) => total + line.debit, 0)
  const credits = journal.reduce((total, line) => total + line.credit, 0)
  assert.equal(debits, credits)
})

test('gross wages and employer NI are debits, PAYE with both NIs, pension and net pay are credits', () => {
  assert.equal(toCsv(toJournal(parseCsv(EXPORT))), [
    'account,debit,credit',
    '7000 Gross wages,3270.50,0.00',
    '7006 Employer NI,220.97,0.00',
    '2210 PAYE and NI,0.00,547.59',
    '2220 Pension,0.00,98.12',
    '2250 Net wages,0.00,2845.76',
  ].join('\n'))
})
