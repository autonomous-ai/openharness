import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseReadings } from '../src/readings.js'

export const top = join(import.meta.dirname, '..')
export const text = (path) => readFileSync(join(top, path), 'utf8')
export const stations = () => JSON.parse(text('data/stations.json'))

// None for a station that has sent nothing yet.
export function readingsOf(id) {
  const path = `data/readings/${id}.csv`
  return existsSync(join(top, path)) ? parseReadings(text(path)) : []
}

const started = performance.now()
export const took = () => `${Math.max(1, Math.round(performance.now() - started))} ms`
