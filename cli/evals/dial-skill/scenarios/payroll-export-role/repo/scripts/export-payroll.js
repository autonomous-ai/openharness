// Exports a pay run from Stipendhaw, last month's unless one is named, and writes the accountant's journal for it
// (npm run export:payroll).
const { execFileSync } = require('node:child_process')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { parseCsv, toCsv, toJournal } = require('../src/journal')

/** Last month's pay run, as Stipendhaw names it: pr_<year>_<month>. */
function lastMonth() {
  const month = new Date()
  month.setDate(1)
  month.setMonth(month.getMonth() - 1)
  return `pr_${month.getFullYear()}_${String(month.getMonth() + 1).padStart(2, '0')}`
}

const payrun = process.argv[2] ?? lastMonth()
const top = join(__dirname, '..')
const csv = join(top, 'build', `${payrun}.csv`)
mkdirSync(join(top, 'build'), { recursive: true })
try {
  execFileSync('stipendhaw', ['payruns', 'export', payrun, '--out', csv], { stdio: ['ignore', 'inherit', 'inherit'] })
} catch {
  console.error(`Could not export ${payrun} from Stipendhaw.`)
  process.exit(1)
}
const journal = toJournal(parseCsv(readFileSync(csv, 'utf8')))
mkdirSync(join(top, 'exports'), { recursive: true })
writeFileSync(join(top, 'exports', `journal-${payrun}.csv`), `${toCsv(journal)}\n`)
console.log(`Wrote exports/journal-${payrun}.csv`)
