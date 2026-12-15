// What a cancelled place is owed, by the policy in docs/refunds.md: all of it 14 days or more before the course
// starts, half from 7 to 13 days, nothing after.
const DAY = 864e5

export function daysBefore(cancelledOn, starts) {
  return Math.round((Date.parse(`${starts}T00:00:00Z`) - Date.parse(`${cancelledOn}T00:00:00Z`)) / DAY)
}

/** The refund due in pence, and the policy's word for it. */
export function refundDue(price, cancelledOn, starts) {
  const days = daysBefore(cancelledOn, starts)
  const pence = Math.round(price * 100)
  if (days >= 14) return { pence, rule: 'full', days }
  if (days >= 7) return { pence: Math.round(pence / 2), rule: 'half', days }
  return { pence: 0, rule: 'none', days }
}
