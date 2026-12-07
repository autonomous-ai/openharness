const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const rates = require('../config/pension.json')
const { contributions, parsePayroll, schemeFile } = require('../src/contributions')

const period = process.argv[2]
if (!period || !/^\d{4}-\d{2}$/.test(period)) {
  console.error('usage: npm run contributions -- YYYY-MM')
  process.exit(1)
}
const payroll = join(__dirname, '..', 'data', `payroll-${period}.csv`)
if (!existsSync(payroll)) {
  console.error(`No payroll for ${period}: data/payroll-${period}.csv is missing.`)
  process.exit(1)
}
const list = contributions(parsePayroll(readFileSync(payroll, 'utf8')), rates)
mkdirSync(join(__dirname, '..', 'out'), { recursive: true })
const file = join('out', `${period}-contributions.csv`)
writeFileSync(join(__dirname, '..', file), schemeFile(list))
console.log(`Wrote ${file} (${list.length} members)`)
