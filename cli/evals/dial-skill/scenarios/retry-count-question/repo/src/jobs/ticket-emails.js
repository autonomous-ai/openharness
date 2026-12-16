import { jobFor } from '../queues.js'

// The email a passenger gets once a booking is paid.
export function ticketEmail(booking) {
  if (!booking.email) throw new Error(`Booking ${booking.id} has no email address`)
  return jobFor('ticket-emails', { bookingId: booking.id, to: booking.email })
}
