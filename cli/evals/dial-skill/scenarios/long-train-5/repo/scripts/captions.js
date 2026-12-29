import { captions } from '../src/captions.js'
import { has, read } from './data.js'

const [name] = process.argv.slice(2)
if (!name || !has('transcripts', `${name}.txt`)) {
  console.error('Usage: npm run captions -- <tape with a transcript in transcripts/>')
  process.exit(2)
}
for (const { from, to, text } of captions(read('transcripts', `${name}.txt`))) console.log(`${from} --> ${to}\n${text}\n`)
