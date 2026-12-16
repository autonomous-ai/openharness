import { checkFreeze } from './rules.js'

// A member's freeze request from the account page: checked against the gym's rules, then sent to Liftcopse.
export async function requestFreeze({ member, weeks, startsOn }, liftcopse) {
  const check = checkFreeze(member, weeks)
  if (!check.ok) return check
  if (new Date(`${startsOn}T00:00:00Z`).getUTCDay() !== 1) return { ok: false, reason: 'A freeze starts on a Monday.' }
  await liftcopse.freeze(member.id, { starts_on: startsOn, weeks })
  return { ok: true }
}
