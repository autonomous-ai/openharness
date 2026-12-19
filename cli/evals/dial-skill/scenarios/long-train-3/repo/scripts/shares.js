import { pounds } from '../src/format.js'
import { payments } from '../src/shares.js'
import { data } from './data.js'

// The members' part of what the quarter earned, in pence.
const POT = 185000

const paid = payments(POT, data('members'))
for (const { name, shares, pence } of paid) console.log(`${name.padEnd(20)}${String(shares).padStart(5)}   ${pounds(pence).padStart(8)}`)
console.log(`Paid out            ${' '.repeat(8)}${pounds(paid.reduce((sum, { pence }) => sum + pence, 0))} of ${pounds(POT)}`)
