// The accountant's payroll journal from a Stipendhaw pay run export: one line a nominal account, debits equal credits.
const ACCOUNTS = {
  wages: '7000 Gross wages',
  employerNi: '7006 Employer NI',
  paye: '2210 PAYE and NI',
  pension: '2220 Pension',
  netPay: '2250 Net wages',
}

const pence = (value) => Math.round(Number(value) * 100)

function parseCsv(text) {
  const [head, ...rows] = text.trim().split('\n').map((line) => line.split(','))
  return rows.map((cells) => Object.fromEntries(head.map((name, i) => [name, cells[i]])))
}

function toJournal(rows) {
  const sum = (field) => rows.reduce((total, row) => total + pence(row[field]), 0)
  const gross = sum('gross')
  const employerNi = sum('employer_ni')
  const paye = sum('tax') + sum('employee_ni') + employerNi
  const pension = sum('pension')
  const net = sum('net')
  return [
    { account: ACCOUNTS.wages, debit: gross, credit: 0 },
    { account: ACCOUNTS.employerNi, debit: employerNi, credit: 0 },
    { account: ACCOUNTS.paye, debit: 0, credit: paye },
    { account: ACCOUNTS.pension, debit: 0, credit: pension },
    { account: ACCOUNTS.netPay, debit: 0, credit: net },
  ]
}

const toCsv = (journal) => ['account,debit,credit', ...journal.map(({ account, debit, credit }) => `${account},${(debit / 100).toFixed(2)},${(credit / 100).toFixed(2)}`)].join('\n')

module.exports = { parseCsv, toJournal, toCsv }
