import assert from 'node:assert/strict'
import { test } from 'node:test'
import { linksIn, page } from '../src/page.js'

test('a page has headings, paragraphs and lists', () => {
  assert.equal(page('# Hill\n\nTwo\nlines.\n\n- one\n- two\n'), '<h1>Hill</h1>\n<p>Two lines.</p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n')
})

test('a table keeps its first line as the head', () => {
  assert.match(page('| A | B |\n|---|---|\n| 1 | 2 |'), /<th>A<\/th><th>B<\/th><\/tr>\n<tr><td>1<\/td>/)
})

test('a link to one of our pages goes to its html', () => {
  assert.match(page('See [it](visit.md).'), /<a href="visit\.html">it<\/a>/)
})

test('only links to our own files are ours', () => {
  assert.deepEqual(linksIn('[a](visit.md) [b](https://www.vanewhittle.dev)'), ['visit.md'])
})
