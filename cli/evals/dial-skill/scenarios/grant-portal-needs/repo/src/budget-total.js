import { readFileSync } from 'node:fs'
import { readBudget } from './budget.js'

const { lines, total } = readBudget(readFileSync(process.argv[2], 'utf8'))
for (const line of lines) console.log(`${line.label.padEnd(26)}£${line.pounds.toLocaleString('en-GB')}`)
console.log(`${'Total'.padEnd(26)}£${total.toLocaleString('en-GB')}`)
