const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const { readRates, readSchedule, top } = require('./data')
const { billedLength, duesOf } = require('./dues')
const { formatPounds } = require('./money')

const longDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

/** One holder's letter: the template with every field filled. */
function renderLetter(entry, schedule, rates, template) {
  const dues = duesOf(entry, rates)
  const table = rates.tables[entry.table]
  const values = {
    holder: entry.holder,
    year: String(schedule.year),
    berth: entry.berth,
    vessel: entry.vessel,
    table: table.label,
    loa: billedLength(entry.loa_m, rates).toFixed(1),
    rate: formatPounds(table.per_metre_pence),
    dues: formatPounds(dues.berth),
    shore_power: dues.power ? formatPounds(dues.power) : 'none',
    concession: dues.discount ? `${rates.concessions[entry.concession].label}, less ${formatPounds(dues.discount)}` : 'none',
    total: formatPounds(dues.total),
    due_date: longDate(schedule.due_date),
  }
  return template.replace(/\{\{(\w+)\}\}/g, (all, name) => {
    if (!(name in values)) throw new Error(`template field {{${name}}} has no value`)
    return values[name]
  })
}

if (require.main === module) {
  const schedule = readSchedule()
  const rates = readRates()
  const template = readFileSync(path.join(top, 'templates', 'dues-letter.md'), 'utf8')
  const dir = path.join(top, 'out', 'letters')
  mkdirSync(dir, { recursive: true })
  for (const entry of schedule.berths) writeFileSync(path.join(dir, `${entry.berth}.md`), renderLetter(entry, schedule, rates, template))
  console.log(`${schedule.berths.length} letters in out/letters/`)
}

module.exports = { renderLetter }
