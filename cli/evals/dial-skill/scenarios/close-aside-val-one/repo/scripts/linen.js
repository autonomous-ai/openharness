import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { linenFor } from '../src/linen.js'

const top = join(import.meta.dirname, '..')
const stays = JSON.parse(readFileSync(join(top, 'data', 'half-term.json'), 'utf8'))
mkdirSync(join(top, 'build'), { recursive: true })
writeFileSync(join(top, 'build', 'linen.json'), `${JSON.stringify(linenFor(stays), null, 2)}\n`)
console.log(`Built build/linen.json for ${stays.length} cottages`)
