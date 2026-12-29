import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { arrivals } from '../src/arrivals.js'

console.log(arrivals(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'data', 'half-term.json'), 'utf8'))))
