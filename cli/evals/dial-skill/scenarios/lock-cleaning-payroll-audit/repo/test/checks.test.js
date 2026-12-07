const test = require('node:test')
const assert = require('node:assert/strict')
const { payeeFindings, payFindings } = require('../src/checks')

const staff = [{ employee_id: 'E1', leaver_date: '', ni_category: 'A' }]
const slip = (fields) => ({
  employee_id: 'E1', period: '2026-08', rate: '12.00', overtime_hours: '0', overtime_pay: '0.00', bank_holiday_hours: '0',
  bank_holiday_pay: '0.00', gross: '1200.00', tax_code: '1257L', ni_category: 'A', pension: '60.00', ...fields,
})

test('passes a payslip paid by the handbook', () => {
  assert.deepEqual(payFindings([slip({ bank_holiday_hours: '8', bank_holiday_pay: '192.00', gross: '1392.00', pension: '69.60' })], staff), [])
})

test('finds overtime paid below 1.5x', () => {
  assert.equal(payFindings([slip({ overtime_hours: '2', overtime_pay: '24.00', gross: '1224.00', pension: '61.20' })], staff).length, 1)
})

test('finds bank holiday hours paid below 2x', () => {
  assert.equal(payFindings([slip({ bank_holiday_hours: '8', bank_holiday_pay: '96.00', gross: '1296.00', pension: '64.80' })], staff).length, 1)
})

test('rounds pension half up to the penny', () => {
  assert.deepEqual(payFindings([slip({ gross: '1999.50', pension: '99.98' })], staff), [])
  assert.equal(payFindings([slip({ gross: '1999.50', pension: '99.97' })], staff).length, 1)
})

test('finds a bank details change with no second approver', () => {
  const changes = [
    { change_id: 'PC-1', employee_id: 'E1', field: 'bank details', changed_on: '2026-09-01', changed_by: 'a', approved_by: 'b', status: 'applied' },
    { change_id: 'PC-2', employee_id: 'E1', field: 'bank details', changed_on: '2026-09-02', changed_by: 'a', approved_by: '', status: 'held' },
  ]
  assert.equal(payeeFindings(changes).length, 1)
})
