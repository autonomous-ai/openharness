const { locale } = require('../config/app.json')

const SHIFT_DATE = new Intl.DateTimeFormat(locale, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
})

function formatShiftDate(date) {
  return SHIFT_DATE.format(date)
}

module.exports = { formatShiftDate }
