// What the gym allows a member to do themselves (docs/membership.md). Each check answers { ok } and, when it refuses,
// the reason the account page shows.

export function checkFreeze(member, weeks) {
  if (!member.active) return { ok: false, reason: 'Only an active membership can be frozen.' }
  if (!Number.isInteger(weeks) || weeks < 1) return { ok: false, reason: 'A freeze is one or more whole weeks.' }
  return { ok: true }
}
