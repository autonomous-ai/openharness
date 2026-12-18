// What a week's stays need from Brackwillow, as the order their CLI takes.
const sum = (stays, field) => stays.reduce((total, stay) => total + stay[field], 0)

export function linenFor(stays) {
  return {
    'double-set': sum(stays, 'doubles'),
    'single-set': sum(stays, 'singles'),
    towel: sum(stays, 'guests'),
  }
}
