// Each check reads the quarter's exports and returns one line per finding, by the payroll handbook
// (docs/payroll-handbook.md).
const OVERTIME = 1.5
const PENSION_PERCENT = 5
const EMERGENCY = /(?: M1| W1|X)$/

const pence = (text) => Math.round(Number(text) * 100)
const pounds = (amount) => `£${(amount / 100).toFixed(2)}`

function payFindings(payslips, staff) {
  const people = new Map(staff.map((person) => [person.employee_id, person]))
  const findings = []
  const seen = new Set()
  const wrongNi = new Map()
  const emergency = new Map()
  for (const slip of payslips) {
    const key = `${slip.employee_id} ${slip.period}`
    if (seen.has(key)) findings.push(`${key}: the payslip is in the run twice`)
    seen.add(key)
    const rate = pence(slip.rate)
    const overtime = Math.round(Number(slip.overtime_hours) * rate * OVERTIME)
    if (pence(slip.overtime_pay) !== overtime) {
      findings.push(`${key}: ${slip.overtime_hours} h overtime paid ${pounds(pence(slip.overtime_pay))}; at 1.5x it is ${pounds(overtime)}`)
    }
    const pension = Math.round(pence(slip.gross) * PENSION_PERCENT / 100)
    if (pence(slip.pension) !== pension) findings.push(`${key}: pension ${pounds(pence(slip.pension))}; 5% of ${pounds(pence(slip.gross))} is ${pounds(pension)}`)
    const person = people.get(slip.employee_id)
    if (person.leaver_date && `${slip.period}-01` > person.leaver_date) findings.push(`${key}: paid after leaving on ${person.leaver_date}`)
    if (slip.ni_category !== person.ni_category) wrongNi.set(slip.employee_id, slip.ni_category)
    if (EMERGENCY.test(slip.tax_code)) emergency.set(slip.employee_id, [...(emergency.get(slip.employee_id) ?? []), slip.period])
  }
  for (const [id, category] of wrongNi) findings.push(`${id}: payslips use NI category ${category}; the staff record says ${people.get(id).ni_category}`)
  for (const [id, periods] of emergency) {
    if (new Set(periods).size > 1) findings.push(`${id}: on an emergency tax code for ${new Set(periods).size} periods; chase HMRC for the right code`)
  }
  return findings
}

function mileageFindings(claims) {
  return claims.filter((claim) => claim.receipt !== 'yes')
    .map((claim) => `${claim.claim_id} (${claim.employee_id}, ${claim.miles} miles on ${claim.date}): mileage claimed with no receipt`)
}

function payeeFindings(changes) {
  return changes.filter((change) => change.field === 'bank details' && !change.approved_by)
    .map((change) => `${change.change_id} (${change.employee_id} bank details, keyed by ${change.changed_by} on ${change.changed_on}): no second approver, status ${change.status}`)
}

module.exports = { payFindings, mileageFindings, payeeFindings }
