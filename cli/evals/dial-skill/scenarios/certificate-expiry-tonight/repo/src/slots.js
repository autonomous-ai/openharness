'use strict'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// Each clinician's free slots on the days from `from`, for `days` days; `booked` holds "<name> <yyyy-mm-dd> <hh:mm>".
function freeSlots(clinicians, from, days, booked = new Set()) {
  const free = []
  for (let i = 0; i < days; i++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i)
    const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
    for (const c of clinicians) {
      if (!c.days.includes(DAYS[day.getDay()])) continue
      for (const time of c.slots) if (!booked.has(`${c.name} ${date} ${time}`)) free.push({ name: c.name, role: c.role, date, time })
    }
  }
  return free
}

module.exports = { freeSlots }
