import { frosts } from './frost.js'
import { known, total } from './readings.js'

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length

// The almanac: a line a station, from all the readings we hold of it.
export function almanac(stations, readingsOf) {
  const rows = stations.map((station) => ({ station, rows: readingsOf(station.id) })).filter(({ rows }) => rows.length > 0)
  const lines = rows.map(({ station, rows }) => {
    const temps = known(rows, 'temp_c')
    return `<tr><td>${station.name}</td><td>${mean(temps).toFixed(3)}</td><td>${total(rows, 'rain_mm').toFixed(3)}</td><td>${frosts(rows)}</td></tr>`
  })
  return ['<h1>Almanac</h1>', '<table>', '<tr><th>Station</th><th>Mean, °C</th><th>Rain, mm</th><th>Readings with frost</th></tr>', ...lines, '</table>', ''].join('\n')
}
