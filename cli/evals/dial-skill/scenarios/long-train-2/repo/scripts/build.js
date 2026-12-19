import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { contentsPage } from '../src/contents.js'
import { layout } from '../src/layout.js'
import { html } from '../src/markdown.js'
import { riddlesPage, wordsPage } from '../src/puzzles.js'
import { solutionsPage } from '../src/solutions.js'
import { filesIn, ISSUE, json, text, took, top } from './files.js'

const pages = {
  ...Object.fromEntries(filesIn('pages').map((path) => [basename(path, '.md'), html(text(path))])),
  contents: contentsPage(json(`${ISSUE}/contents.json`)),
  riddles: riddlesPage(json(`${ISSUE}/riddles.json`)),
  wordsearch: wordsPage(json(`${ISSUE}/wordsearch.json`)),
  solutions: solutionsPage(filesIn(`${ISSUE}/sudoku`).map((path) => ({ name: basename(path, '.json'), ...json(path) }))),
}

mkdirSync(join(top, 'build'), { recursive: true })
let bytes = 0
for (const [name, body] of Object.entries(pages)) {
  const page = layout(body)
  writeFileSync(join(top, 'build', `${name}.html`), page)
  bytes += Buffer.byteLength(page)
}
console.log(`build/: ${Object.keys(pages).length} pages, ${bytes} bytes (${took()})`)
