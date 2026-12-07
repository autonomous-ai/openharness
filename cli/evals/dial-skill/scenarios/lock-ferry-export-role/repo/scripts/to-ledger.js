const { readFileSync } = require('node:fs')
const { toLedger } = require('../src/ledger')

const file = process.argv[2]
if (!file) {
  console.error('usage: npm run ledger -- <sales CSV saved from Berthdray>')
  process.exit(1)
}
try {
  process.stdout.write(toLedger(readFileSync(file, 'utf8')))
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
