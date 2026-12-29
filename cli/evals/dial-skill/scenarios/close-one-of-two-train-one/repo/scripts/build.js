// npm run build: one page a practice, in build/.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { practicePage } from '../src/pages.js'

const practices = JSON.parse(readFileSync('data/practices.json', 'utf8'))
mkdirSync('build', { recursive: true })
for (const practice of practices) writeFileSync(`build/${practice.slug}.html`, practicePage(practice))
console.log(`Built ${practices.length} pages.`)
