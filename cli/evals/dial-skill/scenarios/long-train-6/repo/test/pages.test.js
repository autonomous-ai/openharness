import assert from 'node:assert/strict'
import { test } from 'node:test'
import { render } from '../src/pages.js'

test('a page has its headings, links and lists', () => {
  assert.equal(render('# Hello\n\nSee [us](/contact)\nsoon.\n\n- one\n- two'), '<h1>Hello</h1>\n<p>See <a href="/contact">us</a> soon.</p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n')
})

test('a part stands where its name is', () => {
  assert.equal(render('{{lessons}}', { lessons: '<table></table>' }), '<table></table>\n')
})
