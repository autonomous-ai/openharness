function parsePayroll(text) {
  const [header, ...lines] = text.trim().split(/\r?\n/)
  const columns = header.split(',')
  return lines.map((line) => Object.fromEntries(line.split(',').map((value, i) => [columns[i], value])))
}

// Pay is kept in pence from here on, so no float rounding reaches a payslip.
function pence(pounds) {
  const [whole, part = '0'] = pounds.split('.')
  return Number(whole) * 100 + Number(part.padEnd(2, '0'))
}

const pounds = (amount) => (amount / 100).toFixed(2)

// Staff who opted out of the scheme pay nothing and get nothing from us.
function contributions(rows, rates) {
  return rows.filter((row) => row.opted_in === 'yes').map((row) => {
    const pay = pence(row.gross_pay)
    return {
      staffId: row.staff_id,
      name: row.name,
      pay,
      employee: Math.round(pay * rates.employee_percent / 100),
      employer: Math.round(pay * rates.employer_percent / 100),
    }
  })
}

// The old scheme's upload file.
function schemeFile(list) {
  const lines = list.map((one) => [one.staffId, one.name, pounds(one.pay), pounds(one.employee), pounds(one.employer)].join(','))
  return ['Payroll ID,Member,Pay,Member contribution,Employer contribution', ...lines].join('\n') + '\n'
}

module.exports = { parsePayroll, contributions, schemeFile }
