// Looks for one instructor's lessons that run at the same time, and for a name that is not written as in data/instructors.json.
import { overlaps } from '../src/overlap.js'
import { data, pick } from './data.js'

const names = data('instructors').map(({ name }) => name)
const asked = pick(names.map((name) => name.toLowerCase()), 'an instructor')
const name = names.find((one) => one.toLowerCase() === asked)
const lessons = data('lessons')
const own = lessons.filter(({ instructor }) => instructor.trim().toLowerCase() === asked)
const odd = own.filter(({ instructor }) => instructor !== name)
const both = overlaps(own)
for (const { id, instructor } of odd) console.log(`data/lessons.json, ${id}: instructor is "${instructor}", not "${name}"`)
for (const [a, b] of both) console.log(`${a.id} and ${b.id} run at the same time`)
console.log(`${name}: ${own.length} ${own.length === 1 ? 'lesson' : 'lessons'}, ${both.length === 0 ? 'no clash' : `${both.length} at the same time`}`)
if (odd.length + both.length > 0) process.exitCode = 1
