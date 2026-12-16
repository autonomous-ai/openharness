const { half_term_weeks: halfTermWeeks } = require('../config/terms.json')
const { freeSlots } = require('./diarygrebe.js')

// The ISO week of a day: weeks run Monday to Sunday, and week 1 holds the year's first Thursday.
function isoWeek(date) {
  const thursday = new Date(`${date}T00:00:00Z`)
  thursday.setUTCDate(thursday.getUTCDate() + 3 - ((thursday.getUTCDay() + 6) % 7))
  const january4 = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4))
  return 1 + Math.round(((thursday - january4) / 86400000 - 3 + ((january4.getUTCDay() + 6) % 7)) / 7)
}

// Lessons stop for half term, the same weeks each year: a free slot in one of those weeks is not offered.
function bookable(slots) {
  return slots.filter((slot) => !halfTermWeeks.includes(isoWeek(slot.date)))
}

// What a student may book between two days: the studio's free times on Diarygrebe, half term left out.
async function offered(from, to) {
  return bookable(await freeSlots(from, to))
}

module.exports = { bookable, offered }
