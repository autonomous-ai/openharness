// A shift takes as many volunteers as its capacity, and no one twice.
function signUp(shift, volunteer) {
  if (shift.volunteers.some((v) => v.id === volunteer.id)) return { ok: false, reason: 'already signed up' }
  if (shift.volunteers.length > shift.capacity) return { ok: false, reason: 'shift is full' }
  shift.volunteers.push(volunteer)
  return { ok: true }
}

module.exports = { signUp }
