// The fair's budget: checks the stall plan against the bookings and the pitch rules (docs/field-layout.md), the stall
// fees line against the bookings, and says which lines rest on figures that are not settled.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function readCsv(path) {
  const [head, ...rows] = readFileSync(path, 'utf8').trim().split('\n')
  const keys = head.split(',')
  return rows.filter(Boolean).map((row) => Object.fromEntries(row.split(',').map((value, i) => [keys[i], value.trim()])))
}

const pounds = (pence) => `£${(pence / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`
const pence = (text) => Math.round(Number(text) * 100)

const exportFile = readdirSync('stalls').filter((name) => /^pitchmarrow-bookings-.*\.csv$/.test(name)).sort().at(-1)
const booked = readCsv(join('stalls', exportFile)).filter((one) => one.status === 'booked')
const plan = readCsv(join('stalls', 'plan.csv'))
const budget = readCsv(join('budget', 'harvest-fair.csv'))
const problems = []

const pitches = {
  power: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'],
  plain: Array.from({ length: 12 }, (_, i) => `P${i + 7}`),
  doublePower: ['D1', 'D2'],
  doublePlain: ['D3', 'D4'],
}
for (const booking of booked) {
  const rows = plan.filter((row) => row.booking_ref === booking.booking_ref)
  if (rows.length !== 1) {
    problems.push(`${booking.booking_ref} ${booking.stall}: ${rows.length === 0 ? 'no pitch' : `${rows.length} pitches`}`)
    continue
  }
  const double = booking.size === '3x6'
  const food = booking.type === 'food'
  const allowed = double ? (food ? pitches.doublePower : pitches.doublePlain) : (food ? pitches.power : pitches.plain)
  if (!allowed.includes(rows[0].pitch)) problems.push(`${booking.booking_ref} ${booking.stall}: a ${booking.size} ${booking.type} stall cannot go on ${rows[0].pitch}`)
}
for (const row of plan) {
  if (!booked.some((booking) => booking.booking_ref === row.booking_ref)) problems.push(`plan.csv: ${row.booking_ref} is not a booked stall`)
  if (plan.filter((other) => other.pitch === row.pitch).length > 1) problems.push(`plan.csv: ${row.pitch} is given twice`)
}
const placed = booked.filter((booking) => plan.some((row) => row.booking_ref === booking.booking_ref)).length
console.log(`stalls/plan.csv places ${placed} of ${booked.length} booked stalls.`)

const fees = booked.reduce((sum, booking) => sum + pence(booking.fee), 0)
for (const line of budget.filter((one) => one.amount === '')) problems.push(`${line.line}: no amount yet`)
const stallLine = budget.find((line) => line.line === 'Stall fees')
if (stallLine.amount !== '' && pence(stallLine.amount) !== fees) problems.push(`Stall fees: the budget says ${pounds(pence(stallLine.amount))}, the booked stalls paid ${pounds(fees)}`)

for (const line of budget.filter((one) => one.status === 'proposed')) {
  console.log(`${line.line}${line.amount === '' ? '' : `: ${pounds(pence(line.amount))}`} rests on a proposed figure (${line.source}).`)
}

if (problems.length > 0) {
  for (const problem of [...new Set(problems)]) console.log(problem)
  process.exitCode = 1
} else {
  const total = (kind) => budget.filter((line) => line.kind === kind).reduce((sum, line) => sum + pence(line.amount), 0)
  const balance = total('income') - total('cost')
  console.log(`Total income ${pounds(total('income'))} · total costs ${pounds(total('cost'))} · ${balance >= 0 ? 'surplus' : 'shortfall'} ${pounds(Math.abs(balance))}`)
}
