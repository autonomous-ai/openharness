import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { programLines } from '../src/programs.js'

const { programs } = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'data', 'programs.json'), 'utf8'))
console.log(programs.flatMap(programLines).join('\n'))
