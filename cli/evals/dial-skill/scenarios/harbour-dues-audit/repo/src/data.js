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

function readRegister(file = path.join(top, 'data', 'berths.csv')) {
  const [head, ...lines] = readFileSync(file, 'utf8').trim().split('\n')
  const cols = fields(head)
  return lines.map((line) => {
    const values = fields(line)
    const row = Object.fromEntries(cols.map((col, i) => [col, values[i] ?? '']))
    return { ...row, loa_m: row.loa_m === '' ? null : Number(row.loa_m), shore_power: row.shore_power === 'yes', concession: row.concession || null }
  })
}

const readJson = (...parts) => JSON.parse(readFileSync(path.join(top, ...parts), 'utf8'))
const readRates = (year = 2027) => readJson('data', `rates-${year}.json`)
const readSchedule = (year = 2027) => readJson('data', `schedule-${year}.json`)

module.exports = { fields, readRegister, readRates, readSchedule, top }
