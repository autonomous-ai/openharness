// npm run build: the site into dist/, which the host serves as it is.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pagesFor } from '../src/pages.js'

const shoots = JSON.parse(readFileSync('content/shoots.json', 'utf8'))
rmSync('dist', { recursive: true, force: true })
cpSync('public', 'dist', { recursive: true })
const pages = pagesFor(shoots)
for (const { path, html } of pages) {
  const file = join('dist', path, 'index.html')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, html)
}
console.log(`Built ${pages.length} pages into dist/.`)
