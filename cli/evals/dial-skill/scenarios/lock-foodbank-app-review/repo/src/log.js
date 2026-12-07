function logSignUp(volunteer, shift) {
  console.log(`sign-up shift=${shift.id} name=${volunteer.name} phone=${volunteer.phone}`)
}

module.exports = { logSignUp }
