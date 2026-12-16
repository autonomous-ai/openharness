import { readFileSync } from 'node:fs'

const CHARTS = JSON.parse(readFileSync(new URL('../../data/charts.json', import.meta.url), 'utf8'))

export function chartOf(id) {
  const chart = CHARTS.find((one) => one.id === id)
  if (!chart) throw new Error(`No chart called ${id}`)
  return chart
}
