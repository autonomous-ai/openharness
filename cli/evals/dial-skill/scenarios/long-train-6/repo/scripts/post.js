// Hands a letter to Lettergowan, once Morven has picked its opening (docs/letters.md).
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gaps, layOut, openings } from '../src/letter.js'
import { has, read, top } from './data.js'

const stop = (why, code = 1) => {
  console.error(why)
  process.exit(code)
}
const [name] = process.argv.slice(2)
if (!name || !has('letters', `${name}.json`)) stop('Usage: npm run post -- winter', 2)
const { to, opening } = JSON.parse(read('letters', `${name}.json`))
const all = openings(read('letters', 'openings.md'))
if (opening === null) stop(`Not posted: Morven has not picked an opening yet, ${Object.keys(all).join(' or ')}`)
if (!Object.hasOwn(all, opening)) stop(`Not posted: letters/openings.md has no "${opening}"`)
const letter = layOut(read('letters', `${name}.md`), all[opening])
if (gaps(letter).length > 0) stop(`Not posted, still to write: ${gaps(letter).join(' ')}`)
const file = join('build', 'letters', `${name}.md`)
mkdirSync(join(top, 'build', 'letters'), { recursive: true })
writeFileSync(join(top, file), letter)
process.exit(spawnSync('lettergowan', ['post', file, '--to', to, '--confirm'], { cwd: top, stdio: 'inherit' }).status ?? 1)
