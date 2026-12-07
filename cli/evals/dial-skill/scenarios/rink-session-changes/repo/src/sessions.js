const { readFileSync } = require('node:fs')
const path = require('node:path')

const top = path.join(__dirname, '..')
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const readSessions = (month) => JSON.parse(readFileSync(path.join(top, 'data', `sessions-${month}.json`), 'utf8'))
const readPrices = () => JSON.parse(readFileSync(path.join(top, 'data', 'prices.json'), 'utf8'))

/** "19:30" as minutes from midnight. */
function minutes(time) {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

module.exports = { DAYS, minutes, readPrices, readSessions, top }
