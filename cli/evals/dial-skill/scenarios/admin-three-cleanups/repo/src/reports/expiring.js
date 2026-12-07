import { renewalDate } from '../members.js'
import { daysBetween, formatDate } from '../util.js'

// Members whose plan ends within `days`, soonest first: front desk calls them the week before.
export function expiringSoon(members, today, days = 14) {
  return members
    .filter((member) => member.status === 'active')
    .map((member) => ({ member, ends: renewalDate(member) }))
    .map(({ member, ends }) => ({ id: member.id, name: `${member.firstName} ${member.lastName}`, gym: member.homeGym, ends: formatDate(ends), inDays: daysBetween(today, ends) }))
    .filter(({ inDays }) => inDays >= 0 && inDays <= days)
    .sort((a, b) => a.inDays - b.inDays || a.id.localeCompare(b.id))
}
