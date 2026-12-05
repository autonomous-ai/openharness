'use strict'

/** A customer's phone number as the board prints it: its digits in groups, the last two of three. */
function formatPhone(raw) {
  if (!raw) return ''
  const digits = String(Number(String(raw).replace(/\D/g, '')))
  if (digits.length < 7) return digits
  return `${digits.slice(0, -6)} ${digits.slice(-6, -3)} ${digits.slice(-3)}`
}

module.exports = { formatPhone }
