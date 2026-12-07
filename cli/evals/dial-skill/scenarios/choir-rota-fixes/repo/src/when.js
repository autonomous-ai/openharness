'use strict'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A Choirlintel time as the reminder prints it, in the venue's own time as Choirlintel wrote it: `Tue 8 Dec, 19:30`. */
function whenOf(startsAt) {
  const [date, time] = startsAt.split('T')
  const [year, month, day] = date.split('-').map(Number)
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  return `${DAYS[weekday]} ${day} ${MONTHS[month - 1]}, ${time.slice(0, 5)}`
}

module.exports = { whenOf }
