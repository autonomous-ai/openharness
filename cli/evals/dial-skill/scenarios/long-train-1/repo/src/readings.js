// A station's readings file, as rows. Every cell after the time is a number, and an empty one is null: the instrument
// gave nothing, which is not the same as 0.
export const COLUMNS = ['time', 'temp_c', 'rain_mm', 'pressure_hpa', 'wind_ms']

export function parseReadings(text) {
  const [, ...lines] = text.trimEnd().split('\n')
  return lines.map((line) => {
    const cells = line.split(',')
    if (cells.length !== COLUMNS.length) throw new Error(`a reading needs ${COLUMNS.length} cells: "${line}"`)
    const [time, ...values] = cells
    return Object.fromEntries([['time', time], ...values.map((value, i) => [COLUMNS[i + 1], value === '' ? null : Number(value)])])
  })
}

export const known = (rows, column) => rows.map((row) => row[column]).filter((value) => value !== null)
export const total = (rows, column) => known(rows, column).reduce((sum, value) => sum + value, 0)
