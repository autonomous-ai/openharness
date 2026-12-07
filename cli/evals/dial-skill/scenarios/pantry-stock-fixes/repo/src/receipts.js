'use strict'

const { shortDate } = require('./dates')

/** A name tidied for print: each word capitalised. */
function tidyName(name) {
  return name.trim().toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase())
}

/** The receipt a donor gets for one drop-off. */
function receiptFor(donation) {
  const who = donation.donor ? tidyName(donation.donor.name) : 'a friend of the food bank'
  const count = donation.lines.reduce((sum, line) => sum + line.count, 0)
  const day = shortDate(donation.received_at.slice(0, 10))
  return [
    `Larderholt Community Food Bank · receipt ${donation.receipt_no}`,
    `Thank you, ${who}, for your gift on ${day}: ${count} ${count === 1 ? 'item' : 'items'}, ${donation.weight_kg.toFixed(1)} kg.`,
    'Every tin goes to a family in Larderholt within the month.',
  ].join('\n')
}

module.exports = { receiptFor }
