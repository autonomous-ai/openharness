// Names come from a phone keyboard: stray spaces are common.
function normaliseName(name) {
  return name.replace(/\s+/g, ' ')
}

function maskPhone(phone) {
  const digits = phone.replace(/\D/g, '')
  return `${'*'.repeat(Math.max(digits.length - 3, 0))}${digits.slice(-3)}`
}

module.exports = { normaliseName, maskPhone }
