'use strict'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const minutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

// The show on air at a moment, or null when the station plays its overnight loop.
function onAir(schedule, at) {
  const day = DAYS[at.getDay()]
  const now = at.getHours() * 60 + at.getMinutes()
  return schedule.find((slot) => slot.day === day && minutes(slot.start) <= now && now < minutes(slot.end)) ?? null
}

module.exports = { onAir }
