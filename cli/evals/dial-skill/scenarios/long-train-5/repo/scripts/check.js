// Checks a collection against docs/cataloguing.md.
import { COLLECTIONS, collection, data, has, pick } from './data.js'

const FIELDS = ['id', 'speaker', 'year', 'place', 'minutes', 'shelf', 'transcript', 'rights', 'note']
const places = data('places')
const shelves = data('shelves').map(({ shelf }) => shelf)
const letters = (text) => text.toLowerCase().replace(/[^a-z]/g, '')

function slips(tape) {
  const near = places.find((place) => letters(place) === letters(tape.place))
  return [
    ...FIELDS.filter((field) => tape[field] === undefined).map((field) => `has no ${field}`),
    ...places.includes(tape.place) ? [] : [`place "${tape.place}" is not in data/places.json${near ? `, "${near}" is` : ''}`],
    ...Number.isInteger(tape.minutes) ? [] : [`minutes is ${JSON.stringify(tape.minutes)}, not a whole number`],
    ...shelves.includes(tape.shelf) ? [] : [`shelf "${tape.shelf}" is not in data/shelves.json`],
    ...tape.transcript !== 'file' || has('transcripts', `${tape.id}.txt`) ? [] : [`has no transcripts/${tape.id}.txt`],
    ...['open', 'house', 'family'].includes(tape.rights) ? [] : [`rights "${tape.rights}" is none of open, house, family`],
  ].map((slip) => `${tape.id}: ${slip}`)
}

const name = pick(COLLECTIONS, 'collection')
const { tapes } = collection(name)
const found = tapes.flatMap(slips)
for (const slip of found) console.log(slip)
console.log(`${name}: ${tapes.length} tapes checked, ${found.length === 0 ? 'nothing to put right' : `${found.length} to put right`}`)
if (found.length > 0) process.exitCode = 1
