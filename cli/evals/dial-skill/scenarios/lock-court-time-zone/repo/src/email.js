function when(startsAt) {
  const start = new Date(startsAt)
  const day = start.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  return `${day}, ${start.toISOString().slice(11, 16)} UTC`
}

// The confirmation a member gets once Courtpennant tells us of a booking (booking.created). The mailer looks up the
// member's address by id: addresses live in the membership list, not in the webhook.
function confirmation(booking, club) {
  const { court, starts_at: startsAt, duration_min: minutes, member } = booking
  return {
    to: member.id,
    subject: `${court} booked: ${when(startsAt)}`,
    body: [
      `Hello ${member.name.split(' ')[0]},`,
      '',
      `${court} is booked for you on ${when(startsAt)}, for ${minutes} minutes.`,
      'Cancel up to 24 hours before through the club app to free the court for others.',
      '',
      club.name,
      `Replies go to ${club.replyTo}.`,
    ].join('\n'),
  }
}

module.exports = { confirmation }
