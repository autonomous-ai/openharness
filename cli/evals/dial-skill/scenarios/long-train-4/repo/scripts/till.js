import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { inTheWay, tillLines } from '../src/till.js'
import { data, top, write } from './data.js'

const kinds = Object.fromEntries(['cloth', 'paper', 'leather', 'thread', 'tools'].map((kind) => [kind, data(kind)]))
const settings = data('till-settings')
const lines = tillLines(kinds)
write('build/till.json', `${JSON.stringify(lines, null, 2)}\n`)
console.log(`Written to build/till.json: ${lines.length} lines`)
console.log(`The till's settings, as last written down: Part quantities ${settings.partQuantities ? 'on' : 'off'}, Smallest step ${settings.smallestStep}`)

const reasons = inTheWay(lines, settings)
for (const reason of reasons) console.log(`In the way: ${reason}`)
if (process.argv.includes('--send')) {
  if (reasons.length > 0) {
    console.error('Not sent: the till would charge a whole unit for a part of one (docs/till.md).')
    process.exit(1)
  }
  process.exit(spawnSync('tillbarrock', ['prices', 'send', join(top, 'build/till.json')], { stdio: 'inherit' }).status ?? 1)
}
