'use strict'

/** The name code on a hold-shelf slip: the first four letters of the patron's surname, in capitals. */
function nameCode(name) {
  const surname = name.trim().split(/\s+/)[1] ?? name.trim()
  return surname.replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase()
}

/** The slip for a ready hold: name code, the card's last four digits, the title and the last day to collect it. */
function holdSlip(hold) {
  return [
    `${nameCode(hold.patron.name)} ${hold.patron.card.slice(-4)}`,
    hold.title,
    `Collect by ${hold.pickup_by}`,
  ].join('\n')
}

module.exports = { holdSlip, nameCode }
