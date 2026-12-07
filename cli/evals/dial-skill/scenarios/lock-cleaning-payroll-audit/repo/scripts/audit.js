// The quarterly audit: every check over one quarter's exports, one line per finding.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { parseCsv } = require('../src/csv')
const { mileageFindings, payeeFindings, payFindings } = require('../src/checks')

const dir = process.argv[2]
if (!dir) {
  console.error('Usage: node scripts/audit.js <exports folder>')
  process.exit(2)
}
const read = (name) => parseCsv(readFileSync(join(dir, name), 'utf8'))

const findings = [
  ...payFindings(read('payslips.csv'), read('staff.csv')),
  ...mileageFindings(read('mileage.csv')),
  ...payeeFindings(read('payee-changes.csv')),
]
for (const finding of findings) console.log(`finding  ${finding}`)
console.log(`${findings.length} findings in ${dir}`)
