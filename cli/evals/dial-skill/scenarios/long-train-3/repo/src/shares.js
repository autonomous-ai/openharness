// What each member gets of the pot, in pence, by the shares they hold.
export function payments(pot, members) {
  const all = members.reduce((total, { shares }) => total + shares, 0)
  return members.map((member) => ({ ...member, pence: Math.floor(pot * member.shares / all) }))
}
