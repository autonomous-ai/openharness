/** One CSV line, quoted where a cell needs it (RFC 4180). */
export function csvRow(cells) {
  return cells.map(csvCell).join(',') + '\n'
}

function csvCell(value) {
  const text = value == null ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}
