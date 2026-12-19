// A station's own page: where it is, who keeps it, and its last reading.
const temperature = (c) => c === null ? 'no temperature' : `${c.toFixed(1)} °C`

export function stationPage(station, rows) {
  const last = rows.at(-1)
  return [
    `<h1>${station.name}</h1>`,
    `<p class="place">${station.height_m} m above the sea.</p>`,
    `<p class="keeper">Looked after by ${station.keeper}.</p>`,
    last ? `<p class="now">${temperature(last.temp_c)}, ${last.rain_mm} mm of rain.</p>` : '<p class="now">No readings yet.</p>',
    '',
  ].join('\n')
}
