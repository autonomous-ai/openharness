function toCsv(columns, rows) {
  const lines = rows.map((row) => columns.map((column) => String(row[column] ?? '')).join(','))
  return [columns.join(','), ...lines].join('\n') + '\n'
}

module.exports = { toCsv }
