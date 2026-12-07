import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DATA = new URL('../data/', import.meta.url).pathname

export function readJson(path) {
  return JSON.parse(readFileSync(join(DATA, path), 'utf8'))
}

export function moorings() {
  return readJson('moorings.json')
}

export function calendar() {
  return readJson('calendar.json').events
}

export function tideMonths() {
  return readdirSync(join(DATA, 'tides')).filter((name) => /^\d{4}-\d{2}\.json$/.test(name)).map((name) => name.slice(0, 7)).sort()
}

export function tides(month) {
  return readJson(join('tides', `${month}.json`))
}

export const DATA_DIR = DATA
