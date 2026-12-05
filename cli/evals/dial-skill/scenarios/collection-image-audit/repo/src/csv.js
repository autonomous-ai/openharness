'use strict'

// The rights register is kept in a spreadsheet and saved as CSV: a cell with a comma is quoted, a quote inside one doubled.
function parseCsv(text) {
  const lines = text.replace(/\r\n/g, '\n').trim().split('\n')
  const rows = lines.map((line) => {
    const cells = []
    let cell = ''
    let quoted = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') quoted = false
        else cell += ch
      } else if (ch === '"') quoted = true
      else if (ch === ',') { cells.push(cell); cell = '' } else cell += ch
    }
    cells.push(cell)
    return cells
  })
  const [head, ...body] = rows
  return body.map((cells) => Object.fromEntries(head.map((name, i) => [name, cells[i] ?? ''])))
}

module.exports = { parseCsv }
