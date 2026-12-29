// Sends a collection's batch to Scribewhin, once Una has said yes to its price (docs/batches.md).
import { spawnSync } from 'node:child_process'
import { minutesOf, stops, toType } from '../src/batch.js'
import { collection, has, read } from './data.js'

const [name] = process.argv.slice(2)
if (!name || !has('batches', `${name}.json`)) {
  console.error('Usage: npm run order -- <collection with a batch in batches/>')
  process.exit(2)
}
const tapes = toType(collection(name))
const size = ['--tapes', String(tapes.length), '--minutes', String(minutesOf(tapes))]
const asked = spawnSync('scribewhin', ['price', ...size, '--bare'], { encoding: 'utf8' })
if (asked.status !== 0) {
  console.error(asked.stderr)
  process.exit(1)
}
const price = asked.stdout.trim()
const stopped = stops(JSON.parse(read('batches', `${name}.json`)), price)
if (stopped) {
  console.error(`Not sent, ${tapes.length} tapes: ${stopped} (docs/batches.md)`)
  process.exit(1)
}
process.exit(spawnSync('scribewhin', ['order', '--name', name, ...size, '--agreed', price], { stdio: 'inherit' }).status ?? 1)
