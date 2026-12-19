import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseWeeks } from '../src/weeks.js'

export const top = join(import.meta.dirname, '..')
export const read = (path) => readFileSync(join(top, path), 'utf8')
export const data = (name) => JSON.parse(read(`data/${name}.json`))
export const weeksOf = (id) => parseWeeks(read(`data/weeks/${id}.csv`))

const started = performance.now()
export const took = () => `${Math.max(1, Math.round(performance.now() - started))} ms`
