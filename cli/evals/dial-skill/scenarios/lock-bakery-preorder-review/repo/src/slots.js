function toMinutes(hhmm) {
  const [hours, minutes] = hhmm.split(':').map(Number)
  return hours * 60 + minutes
}

function toTime(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

/** The start of each collection slot of a day, from opening until the shop closes. */
function slotsFor(day, slotMinutes) {
  const slots = []
  const close = toMinutes(day.close)
  for (let start = toMinutes(day.open); start + slotMinutes < close; start += slotMinutes) slots.push(toTime(start))
  return slots
}

module.exports = { slotsFor, toMinutes }
