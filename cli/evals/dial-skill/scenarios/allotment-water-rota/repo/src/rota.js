'use strict'

const { isAway, parseAway } = require('./dates')

/** The plot holders in members.csv, in plot order. */
function readMembers(text) {
  const [header, ...rows] = text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => line.split(',').map((field) => field.trim()))
  return rows
    .map((row) => Object.fromEntries(header.map((key, i) => [key, row[i] ?? ''])))
    .sort((a, b) => Number(a.plot) - Number(b.plot))
}

/** A month's watering rota, "yyyy-mm": one plot holder a day, in plot order, going round, skipping whoever is away that
 *  day. `unread` lists the away notes that are not dates; those members are counted as here. */
function buildRota(membersText, month) {
  const members = readMembers(membersText).map((m) => ({ ...m, dates: parseAway(m.away) }))
  const unread = members.filter((m) => m.away !== '' && m.dates === null).map(({ name, away }) => ({ name, away }))
  const [year, mon] = month.split('-').map(Number)
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate()
  const days = []
  let next = 0
  for (let d = 1; d <= last; d++) {
    const date = new Date(Date.UTC(year, mon - 1, d))
    const iso = date.toISOString().slice(0, 10)
    const tried = members.findIndex((_, i) => !isAway(members[(next + i) % members.length].dates, date))
    if (tried === -1) {
      days.push({ date: iso, plot: '', name: '' })
      continue
    }
    const member = members[(next + tried) % members.length]
    days.push({ date: iso, plot: member.plot, name: member.name })
    next = (next + tried + 1) % members.length
  }
  return { days, unread }
}

module.exports = { buildRota, readMembers }
