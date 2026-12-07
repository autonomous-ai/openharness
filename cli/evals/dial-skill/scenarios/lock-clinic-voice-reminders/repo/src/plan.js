import { render } from './messages.js'
import { reminderTimes } from './timing.js'

/** Every reminder due in [from, to), each with the text to send, in the order they fall due. */
export function dueReminders(appointments, from, to) {
  return appointments
    .flatMap((appointment) => reminderTimes(appointment.start, appointment.booked_at).map(({ kind, at }) => ({
      id: `${appointment.id}-${kind}`,
      phone: appointment.phone,
      kind,
      at,
      text: render(kind, { ...appointment, time: appointment.start.slice(11) }),
    })))
    .filter(({ at }) => at >= from && at < to)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
}
