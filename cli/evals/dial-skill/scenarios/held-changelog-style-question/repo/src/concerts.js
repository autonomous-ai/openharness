// Upcoming concerts, soonest first.
const upcoming = (concerts, today) => concerts.filter((c) => c.date >= today).sort((a, b) => a.date.localeCompare(b.date))

module.exports = { upcoming }
