// Asks Scribewhin what a collection's batch would cost. Asking is free.
import { spawnSync } from 'node:child_process'
import { minutesOf, toType } from '../src/batch.js'
import { collection, COLLECTIONS, pick } from './data.js'

const tapes = toType(collection(pick(COLLECTIONS, 'collection')))
if (tapes.length === 0) {
  console.log('Every tape has its transcript.')
  process.exit(0)
}
process.exit(spawnSync('scribewhin', ['price', '--tapes', String(tapes.length), '--minutes', String(minutesOf(tapes))], { stdio: 'inherit' }).status ?? 1)
