import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contentsPage } from '../src/contents.js'
import { layout } from '../src/layout.js'
import { html } from '../src/markdown.js'
import { riddlesPage, wordsPage } from '../src/puzzles.js'

test('the contents have a row a puzzle, with who set it', () => {
  const page = contentsPage({ issue: 9, title: 'Moths', puzzles: [{ page: 2, kind: 'Sudoku', title: '1', level: 4, minutes: 20, setter: 'Ada Pike' }] })
  assert.match(page, /<h1>Issue 9: Moths<\/h1>/)
  assert.match(page, /<td>Sudoku: 1<\/td>.*<td>20 min<\/td><td>Ada Pike<\/td>/)
})

test('riddles are shown without their answers', () => {
  const page = riddlesPage([{ question: 'What has a neck and no head?', answer: 'A bottle' }])
  assert.match(page, /no head\?/)
  assert.doesNotMatch(page, /bottle/)
})

test('the wordsearch has all its words', () => {
  const page = wordsPage({ title: 'Trees', words: ['OAK', 'ASH'] })
  for (const word of ['Trees', 'OAK', 'ASH']) assert.ok(page.includes(word))
})

test('a page has headings, bold, links and tables', () => {
  assert.equal(html('# One\n\n**Two** [three](three.html)'), '<h1>One</h1>\n<p><b>Two</b> <a href="three.html">three</a></p>')
  assert.equal(html('| a | b |\n|---|---|\n| 1 | 2 |'), '<table>\n<tr><th>a</th><th>b</th></tr>\n<tr><td>1</td><td>2</td></tr>\n</table>')
})

test('every page has the footer', () => {
  assert.match(layout('<h1>Letters</h1>'), /<h1>Letters<\/h1>\n<footer>Cluehollin/)
})
