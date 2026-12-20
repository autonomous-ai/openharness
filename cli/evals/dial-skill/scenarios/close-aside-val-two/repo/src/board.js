// The hut's board: one line a station, with its last reading.
function line(station, latest) {
  const row = latest[station.id]
  return `${station.name.padEnd(16)}${row.from.padEnd(5)}${row.mph} mph, gusting ${row.gust} mph`
}

function board(stations, latest) {
  return stations.map((station) => line(station, latest)).join('\n')
}

module.exports = { board }
