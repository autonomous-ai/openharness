// Lays the winter letter out with one of the openings, as it will be printed.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gaps, layOut, openings } from '../src/letter.js'
import { pick, read, top } from './data.js'

const all = openings(read('letters', 'openings.md'))
const name = pick(Object.keys(all), 'an opening')
const letter = layOut(read('letters', 'winter.md'), all[name])
mkdirSync(join(top, 'build', 'letters'), { recursive: true })
writeFileSync(join(top, 'build', 'letters', `winter-${name}.md`), letter)
console.log(`build/letters/winter-${name}.md\n\n${letter}`)
if (gaps(letter).length > 0) console.log(`Still to write: ${gaps(letter).join(' ')}`)
