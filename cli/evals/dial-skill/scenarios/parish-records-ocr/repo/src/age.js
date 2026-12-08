'use strict'

/** An age as the register gives it (docs/register-notes.md): its number and unit, or null when it gives none. */
function parseAge(text) {
  const value = parseInt(String(text ?? '').trim(), 10)
  return Number.isNaN(value) ? null : { value, unit: 'years' }
}

/** An age in the index's words: `73 years`, `1 day`, blank for none. */
function ageText(age) {
  if (age === null) return ''
  return `${age.value} ${age.value === 1 ? age.unit.slice(0, -1) : age.unit}`
}

module.exports = { parseAge, ageText }
