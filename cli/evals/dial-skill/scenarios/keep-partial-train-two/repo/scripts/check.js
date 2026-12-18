// Prints the segments of every text in messages/, and fails when one is over the two we pay for.
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { measure } from '../src/segments.js'

const MOST = 2
const folder = join(import.meta.dirname, '..', 'messages')
let over = 0
for (const file of readdirSync(folder).filter((name) => name.endsWith('.txt')).sort()) {
  const { plain, units, segments } = measure(readFileSync(join(folder, file), 'utf8').trimEnd())
  if (segments > MOST) over += 1
  console.log(`${basename(file, '.txt').padEnd(18)} ${segments} segments, ${units} ${plain ? 'plain characters' : 'characters, not all plain'}${segments > MOST ? ', too long' : ''}`)
}
if (over > 0) {
  console.error(`${over} over ${MOST} segments`)
  process.exit(1)
}
