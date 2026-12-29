import { search } from '../src/search.js'
import { allTapes } from './data.js'

const words = process.argv.slice(2).join(' ')
if (!words) {
  console.error('Usage: npm run find -- <words>')
  process.exit(2)
}
const found = search(allTapes(), words)
for (const { id, speaker, year, place, note } of found) console.log(`${id.padEnd(13)}${speaker}, ${year}, ${place}: ${note}`)
console.log(found.length === 0 ? 'Nothing found' : `${found.length} found`)
