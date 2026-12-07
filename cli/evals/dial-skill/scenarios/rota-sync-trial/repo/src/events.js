export const TIMEZONE = 'Europe/London'

const TITLES = { phones: 'Helpline: phones', 'on-call': 'Helpline: on call' }

function nextDay(date) {
  const day = new Date(`${date}T00:00:00Z`)
  day.setUTCDate(day.getUTCDate() + 1)
  return day.toISOString().slice(0, 10)
}

// An on-call shift ends the next morning: its end time is before its start.
export function toEvent(shift, calendarId) {
  const endDate = shift.end <= shift.start ? nextDay(shift.date) : shift.date
  return {
    calendar: calendarId,
    start: `${shift.date}T${shift.start}`,
    end: `${endDate}T${shift.end}`,
    timezone: TIMEZONE,
    summary: TITLES[shift.role] ?? `Helpline: ${shift.role}`,
    description: `Ward Hollow rota, ${shift.volunteer}`,
  }
}
