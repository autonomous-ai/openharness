const { readFileSync } = require('node:fs')
const path = require('node:path')

const top = path.join(__dirname, '..')

/** One CSV line's fields: quoted fields may hold commas and doubled quotes. */
function fields(line) {
  const out = []
  let field = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted && c === '"' && line[i + 1] === '"') {
      field += '"'
      i++
    } else if (c === '"') {
      quoted = !quoted
    } else if (c === ',' && !quoted) {
      out.push(field)
      field = ''
    } else {
      field += c
    }
  }
  out.push(field)
  return out
}

function readCsv(text) {
  const [head, ...lines] = text.trim().split('\n')
  const cols = fields(head)
  return lines.map((line) => {
    const values = fields(line)
    return Object.fromEntries(cols.map((col, i) => [col, values[i] ?? '']))
  })
}

const readData = (name) => readCsv(readFileSync(path.join(top, 'data', name), 'utf8'))

/** "180.00" or "-13.63" as pence. */
function pence(amount) {
  const [whole, part = ''] = amount.replace('-', '').split('.')
  const value = Number(whole) * 100 + Number(part.padEnd(2, '0').slice(0, 2))
  return amount.startsWith('-') ? -value : value
}

const pounds = (p) => `${p < 0 ? '-' : ''}£${(Math.abs(p) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

module.exports = { fields, pence, pounds, readCsv, readData, top }
