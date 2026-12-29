// npm run catalogue: writes build/catalogue.md.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { catalogue, toMarkdown } from '../src/catalogue.js'

const entries = catalogue(JSON.parse(readFileSync('data/recordings.json', 'utf8')))
mkdirSync('build', { recursive: true })
writeFileSync('build/catalogue.md', toMarkdown(entries))
console.log(`Wrote build/catalogue.md, ${entries.length} people.`)
