const assert = require('node:assert/strict')
const { test } = require('node:test')
const { contributions, parsePayroll, schemeFile } = require('../src/contributions')

const PAYROLL = `staff_id,name,gross_pay,opted_in
CS-030,Ada Quill,2000.00,yes
CS-031,Ben Rook,3100.50,no
`
const RATES = { employee_percent: 5, employer_percent: 4 }

test('leaves out staff who opted out', () => {
  assert.deepEqual(contributions(parsePayroll(PAYROLL), RATES).map(({ staffId }) => staffId), ['CS-030'])
})

test("writes the scheme's file in pounds", () => {
  assert.equal(schemeFile(contributions(parsePayroll(PAYROLL), RATES)), `Payroll ID,Member,Pay,Member contribution,Employer contribution
CS-030,Ada Quill,2000.00,100.00,80.00
`)
})
