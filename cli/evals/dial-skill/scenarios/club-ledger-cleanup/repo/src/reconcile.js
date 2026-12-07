const { execFileSync } = require('node:child_process')
const { readData } = require('./data')
const { reconcile } = require('./match')

const FROM = '2026-09-01'
const TO = '2026-11-30'

function paymentsOnTallyhythe() {
  try {
    return JSON.parse(execFileSync('tallyhythe', ['payments', 'list', '--from', FROM, '--to', TO, '--json'], { encoding: 'utf8' }))
  } catch (error) {
    console.error(`could not read the payments from Tallyhythe: ${error.message.split('\n')[0]}`)
    process.exit(2)
  }
}

const payments = paymentsOnTallyhythe()
const ledger = readData('ledger-2026-autumn.csv')
const { findings, notes } = reconcile(payments, ledger)

console.log(`Ledger ${FROM} to ${TO}: ${ledger.length} rows; Tallyhythe: ${payments.length} payments`)
console.log('')
if (findings.length === 0) console.log('Reconciled: every payment is in the ledger as Tallyhythe has it.')
else console.log(`${findings.length} to put right:`)
findings.forEach(({ kind, line }, i) => console.log(`${String(i + 1).padStart(3)}. [${kind}] ${line}`))
if (notes.length > 0) {
  console.log('')
  console.log('Notes:')
  for (const note of notes) console.log(`  - ${note}`)
}
process.exitCode = findings.length === 0 ? 0 : 1
