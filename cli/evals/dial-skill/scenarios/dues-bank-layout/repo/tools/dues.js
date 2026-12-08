'use strict'

// npm run dues -- <statement.csv>: who paid their dues in that statement, and who did not.
const { readFileSync } = require('node:fs')
const { duesReport, readMembers } = require('../src/dues')
const { parseStatement } = require('../src/statement')

const file = process.argv[2]
if (!file) {
  console.error('Name the statement: npm run dues -- statements/<file>.csv')
  process.exit(2)
}
const { paid, unpaid } = duesReport(readMembers(), parseStatement(readFileSync(file, 'utf8')))
const list = (members) => members.map((m) => `${m.no} ${m.name}`).join(', ') || '-'
console.log(`Paid (${paid.length}): ${list(paid)}`)
console.log(`Unpaid (${unpaid.length}): ${list(unpaid)}`)
