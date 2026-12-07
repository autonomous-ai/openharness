const { execFileSync } = require('node:child_process')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { toLedger } = require('../src/ledger')

const at = process.argv.indexOf('--day')
const day = at === -1 ? undefined : process.argv[at + 1]
if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
  console.error('usage: npm run export -- --day YYYY-MM-DD')
  process.exit(1)
}

let csv
try {
  csv = execFileSync('berthdray', ['reports', 'sales', '--date', day, '--format', 'csv'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
} catch (error) {
  console.error(`berthdray: ${(error.stderr || error.message).trim()}`)
  process.exit(1)
}
const ledger = toLedger(csv)
mkdirSync(join(__dirname, '..', 'ledger'), { recursive: true })
const file = join('ledger', `${day}.csv`)
writeFileSync(join(__dirname, '..', file), ledger)
console.log(`Wrote ${file} (${ledger.trim().split('\n').length - 1} lines)`)
