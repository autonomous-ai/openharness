const { half_terms: halfTerms } = require('../config/terms.json')

// Lessons stop for half term: a free slot in one of those weeks is not offered.
function bookable(slots) {
  return slots.filter((slot) => !halfTerms.some(({ from, to }) => slot.date >= from && slot.date <= to))
}

module.exports = { bookable }
