// npm run affected -- <cabinet>: writes build/affected.json, the refs of the customers on it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { onCabinet } from '../src/customers.js'

const cabinet = Number(process.argv[2])
if (!Number.isInteger(cabinet) || cabinet < 1) {
  console.error('Usage: npm run affected -- <cabinet>')
  process.exit(2)
}
const refs = onCabinet(JSON.parse(readFileSync('data/customers.json', 'utf8')), cabinet)
mkdirSync('build', { recursive: true })
writeFileSync('build/affected.json', `${JSON.stringify(refs, null, 2)}\n`)
console.log(`Wrote build/affected.json, ${refs.length} customers on cabinet ${cabinet}.`)
