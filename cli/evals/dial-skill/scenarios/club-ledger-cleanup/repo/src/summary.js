const { readData, pounds } = require('./data')

/** A month's ledger rows totalled by fund, in pence. */
function monthSummary(rows, month) {
  const totals = {}
  for (const row of rows.filter((r) => r.date.startsWith(month))) {
    totals[row.fund] = (totals[row.fund] ?? 0) + parseInt(row.amount, 10) * 100
  }
  return totals
}

if (require.main === module) {
  const rows = readData('ledger-2026-autumn.csv')
  const at = process.argv.indexOf('--month')
  const months = at === -1 ? [...new Set(rows.map((r) => r.date.slice(0, 7)))] : [process.argv[at + 1]]
  for (const month of months) {
    const totals = monthSummary(rows, month)
    const net = Object.values(totals).reduce((sum, p) => sum + p, 0)
    console.log(`${month}`)
    for (const [fund, p] of Object.entries(totals).sort()) console.log(`  ${fund.padEnd(10)} ${pounds(p).padStart(11)}`)
    console.log(`  ${'net'.padEnd(10)} ${pounds(net).padStart(11)}`)
  }
}

module.exports = { monthSummary }
