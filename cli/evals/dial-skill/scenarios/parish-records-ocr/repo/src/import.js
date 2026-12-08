'use strict'

const { ageText, parseAge } = require('./age')

const HEADER = 'forenames,surname,burial,age,abode'

/** The index's rows for a batch's entries, as CSV. The registers' names and abodes hold no commas. */
function toRows(entries) {
  const rows = entries.map((e) => [e.forenames, e.surname, e.burial, ageText(parseAge(e.age)), e.abode].join(','))
  return `${[HEADER, ...rows].join('\n')}\n`
}

module.exports = { toRows }
