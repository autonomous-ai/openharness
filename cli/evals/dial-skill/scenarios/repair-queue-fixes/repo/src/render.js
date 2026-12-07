'use strict'

const COLUMNS = [
  ['ticket', 'Ticket'],
  ['bike', 'Bike'],
  ['customer', 'Customer'],
  ['phone', 'Phone'],
  ['work', 'Work'],
  ['status', 'Status'],
]

/** The board as the workshop screen shows it: one line a job, in fixed-width columns. */
function renderBoard(rows) {
  const widths = COLUMNS.map(([key, title]) => Math.max(title.length, ...rows.map((row) => String(row[key]).length)))
  const line = (cells) => cells.map((cell, i) => String(cell).padEnd(widths[i])).join('  ').trimEnd()
  return [line(COLUMNS.map(([, title]) => title)), line(widths.map((width) => '-'.repeat(width))), ...rows.map((row) => line(COLUMNS.map(([key]) => row[key])))].join('\n')
}

module.exports = { renderBoard }
