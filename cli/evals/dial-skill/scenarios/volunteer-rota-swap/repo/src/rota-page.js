// The week's rota as the page in the hall's window and on the website shows it: one row a shift, by day.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function dayLabel(day) {
  const date = new Date(`${day}T12:00:00Z`)
  return `${DAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
}

export function timeLabel(time) {
  return time
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function rotaPage(week) {
  const rows = [...week.shifts]
    .sort((a, b) => `${a.day} ${a.start}`.localeCompare(`${b.day} ${b.start}`))
    .map((shift) => `    <tr><td>${dayLabel(shift.day)}</td><td>${timeLabel(shift.start)}–${timeLabel(shift.end)}</td><td>${escape(shift.role)}</td><td>${escape(shift.volunteer)}</td></tr>`)
  return [
    '<table class="rota">',
    `  <caption>Week of ${dayLabel(week.week)}</caption>`,
    ...rows,
    '</table>',
  ].join('\n')
}
