import { corrected } from './calibrate.js'

const show = (value) => String(value)

/** One line a probe: its lowest, highest and mean, calibrated. `rows` are its readings, `line` its calibration. */
export function lineOf(id, rows, line) {
  const values = rows.map(({ raw }) => corrected(raw, line))
  const hours = rows.map(({ hour }) => hour)
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  const parts = [`${hours.length} readings`, `low ${show(Math.min(...values))}`, `high ${show(Math.max(...values))}`, `mean ${show(mean)}`]
  return `${id}  ${parts.join(', ')}`
}

export function rowsOf(text) {
  return text.trim().split('\n').slice(1).map((row) => {
    const [probe, hour, raw] = row.split(',')
    return { probe, hour: Number(hour), raw: Number(raw) }
  })
}
