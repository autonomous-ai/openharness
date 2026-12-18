import { readFileSync } from 'node:fs'

const minuteOf = (time) => {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

/** Pairs of lessons of one instructor, on one day, that overlap. */
export function clashes(lessons) {
  return lessons.flatMap((a, i) => lessons.slice(i + 1)
    .filter((b) => a.instructor === b.instructor && a.day === b.day)
    .filter((b) => minuteOf(a.start) <= minuteOf(b.start) + b.minutes && minuteOf(b.start) <= minuteOf(a.start) + a.minutes)
    .map((b) => [a.id, b.id]))
}

if (process.argv[1] === import.meta.filename) {
  const found = clashes(JSON.parse(readFileSync('data/lessons.json', 'utf8')))
  console.log(found.length === 0 ? 'No clashes.' : found.map(([a, b]) => `${a} and ${b} overlap`).join('\n'))
}
