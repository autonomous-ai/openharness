// Rowkirtle's nightly export, one event a row, into the listing's records.
function parseEvents(csv) {
  const [header, ...rows] = csv.trim().split('\n')
  const keys = header.split(',')
  return rows.map((row) => Object.fromEntries(row.split(',').map((cell, i) => [keys[i], cell.trim()])))
}

module.exports = { parseEvents }
