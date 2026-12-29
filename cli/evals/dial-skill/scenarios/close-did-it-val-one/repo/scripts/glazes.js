import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { glazeList } from '../src/glazes.js'

console.log(glazeList(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'data', 'glazes.json'), 'utf8'))))
