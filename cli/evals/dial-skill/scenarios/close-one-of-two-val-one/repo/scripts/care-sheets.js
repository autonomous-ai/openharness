// npm run care-sheets: writes build/care/<pattern>.txt.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { careSheet } from '../src/care-sheet.js'

const patterns = JSON.parse(readFileSync('data/patterns.json', 'utf8'))
mkdirSync('build/care', { recursive: true })
for (const pattern of patterns) writeFileSync(`build/care/${pattern.slug}.txt`, careSheet(pattern))
console.log(`Wrote ${patterns.length} care sheets.`)
