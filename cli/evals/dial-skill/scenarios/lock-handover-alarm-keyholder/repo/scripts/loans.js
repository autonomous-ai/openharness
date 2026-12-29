// The Saturday desk sheet: every loan, newest first, with dates as the desk writes them (dd/mm/yyyy).
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const [head, ...rows] = readFileSync(join(__dirname, '..', 'data', 'loans.csv'), 'utf8').trim().split('\n')
const keys = head.split(',')
const loans = rows.map((line) => Object.fromEntries(line.split(',').map((value, i) => [keys[i], value === '' ? null : value])))

function day(iso) {
  const [y, m, d] = iso.split('-')
  return `${d}/${m}/${y}`
}

console.log('bike,borrower,out,returned')
for (const loan of loans.sort((a, b) => b.out.localeCompare(a.out))) {
  console.log([loan.bike, loan.borrower, day(loan.out), day(loan.returned)].join(','))
}
