// A CSV with a header line and no commas inside a value, as our two are.
function rowsOf(text) {
  const [header, ...lines] = text.trim().split('\n').map((line) => line.split(','))
  return lines.map((values) => Object.fromEntries(header.map((name, i) => [name, values[i].trim()])))
}

module.exports = { rowsOf }
