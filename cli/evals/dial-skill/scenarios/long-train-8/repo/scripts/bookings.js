import { data, nightOf, report, wordOr } from './data.js'

const night = nightOf(wordOr('node scripts/bookings.js <night>'))
const bookings = data(`bookings/${night.id}`)
const sum = (of) => bookings.reduce((total, booking) => total + booking[of], 0)
const people = sum('adults') + sum('children')
report(
  people > night.places ? [`${night.id}: ${people} people for ${night.places} places`] : [],
  `${night.id}: ${bookings.length} bookings, ${people} people for ${night.places} places, ${sum('children')} of them children`,
)
