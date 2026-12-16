const policy = require('../config/policy.json')

// Cancelled at least the window before the session, the deposit goes back; any later, the club keeps it.
function refundPence(booking, cancelledAt) {
  const hoursBefore = (new Date(booking.startsAt) - new Date(cancelledAt)) / 3_600_000
  return hoursBefore >= policy.cancel_window_hours ? policy.deposit_pence : 0
}

function lateFeePence(minutesLate) {
  return minutesLate > 15 ? policy.late_return_fee_pence : 0
}

module.exports = { policy, refundPence, lateFeePence }
