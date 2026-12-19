// npm run speeds: each customer's last speed test.
import { readFileSync } from 'node:fs'
import { speedLine } from '../src/customers.js'

for (const customer of JSON.parse(readFileSync('data/customers.json', 'utf8'))) console.log(speedLine(customer))
