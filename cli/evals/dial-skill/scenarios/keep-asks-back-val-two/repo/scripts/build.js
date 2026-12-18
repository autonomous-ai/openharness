// npm run build: writes build/status.html.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { statusPage } from '../src/page.js'

mkdirSync('build', { recursive: true })
writeFileSync('build/status.html', statusPage(JSON.parse(readFileSync('data/components.json', 'utf8'))))
console.log('Wrote build/status.html')
