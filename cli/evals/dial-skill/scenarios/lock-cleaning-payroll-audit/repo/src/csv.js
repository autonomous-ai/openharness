// Wagehithe's exports: a header row, then one row per line.
function parseCsv(text) {
  const [header, ...lines] = text.trim().split('\n')
  const keys = header.split(',')
  return lines.map((line) => {
    const values = line.split(',')
    return Object.fromEntries(keys.map((key, i) => [key, values[i] ?? '']))
  })
}

module.exports = { parseCsv }
