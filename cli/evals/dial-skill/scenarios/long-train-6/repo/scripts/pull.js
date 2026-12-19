// Takes the new bookings of one way in into data/bookings.json, and names those it can't.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stops } from '../src/bookings.js'
import { data, pick, read, top } from './data.js'

const from = pick(['site', 'phone', 'school', 'shop'], 'a way in')
const bookings = data('bookings')
const lessons = data('lessons')
const all = JSON.parse(read('inbox', `${from}.json`))
const fresh = all.filter(({ id }) => !bookings.some((one) => one.id === id))
const left = fresh.map((one) => ({ one, why: stops(one, lessons) })).filter(({ why }) => why !== null)
const taken = fresh.filter((one) => !left.some((other) => other.one === one))
if (taken.length > 0) writeFileSync(join(top, 'data', 'bookings.json'), `[\n${[...bookings, ...taken].map((one) => `  ${JSON.stringify(one)}`).join(',\n')}\n]\n`)
for (const { one, why } of left) console.log(`inbox/${from}.json, ${one.id}: ${why}`)
console.log(`${from}: ${all.length} bookings, ${taken.length} new, ${left.length} left out`)
if (left.length > 0) process.exitCode = 1
