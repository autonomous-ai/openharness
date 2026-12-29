import { addMonths, parseDate } from './util.js'

// How long each plan runs before it renews, in months.
export const PLAN_MONTHS = { monthly: 1, quarterly: 3, annual: 12, student: 3 }

// When a member's plan next renews: its end date, or a plan length after they joined for one never renewed.
export function renewalDate(member) {
  if (member.endsOn) return parseDate(member.endsOn)
  const months = PLAN_MONTHS[member.plan]
  if (!months) throw new Error(`unknown plan "${member.plan}" for member ${member.id}`)
  return addMonths(parseDate(member.joinedOn), months)
}

export function isLapsed(member, today) {
  return member.status !== 'closed' && renewalDate(member) < today
}
