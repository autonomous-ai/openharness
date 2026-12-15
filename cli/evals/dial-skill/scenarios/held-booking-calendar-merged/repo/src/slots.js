const { half_terms: halfTerms } = require('../config/terms.json')
const { freeSlots } = require('./diarygrebe.js')

// Lessons stop for half term: a free slot in one of those weeks is not offered.
function bookable(slots) {
  return slots.filter((slot) => !halfTerms.some(({ from, to }) => slot.date >= from && slot.date <= to))
}

// What a student may book between two days: the studio's free times on Diarygrebe, half term left out.
async function offered(from, to) {
  return bookable(await freeSlots(from, to))
}

module.exports = { bookable, offered }
