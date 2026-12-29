// The confirmation an owner gets once a groom is booked.
function confirmation({ owner, dog, groom, at }) {
  return {
    from: process.env.BOOKINGS_FROM,
    subject: `${dog}'s ${groom} is booked`,
    text: `Hello ${owner},\n\n${dog} is booked in for a ${groom} on ${at}. Reply to this mail to change it.\n`,
  }
}

module.exports = { confirmation }
