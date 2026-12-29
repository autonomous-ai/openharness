import { toEvent } from './events.js'

// Each shift goes to its volunteer's calendar, or every shift to one calendar when one is named (a trial).
export async function syncRota({ shifts, volunteers, agendrake, calendar }) {
  const calendars = new Map(volunteers.map(({ name, calendar_id }) => [name, calendar_id]))
  let sent = 0
  for (const shift of shifts) {
    const calendarId = calendar ?? calendars.get(shift.volunteer)
    if (!calendarId) throw new Error(`no calendar for ${shift.volunteer}`)
    await agendrake.createEvent(toEvent(shift, calendarId))
    sent += 1
  }
  return sent
}
