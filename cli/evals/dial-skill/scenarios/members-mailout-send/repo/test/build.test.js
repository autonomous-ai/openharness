import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { emptyLinks, inline, toHtml } from '../src/build.js'

test('makes bold text and links', () => {
  assert.equal(inline('**Tea** at [the hall](https://guildpennon.com/hall)'), '<strong>Tea</strong> at <a href="https://guildpennon.com/hall">the hall</a>')
})

test('escapes what HTML would read', () => {
  assert.equal(inline('Fish & chips <after>'), 'Fish &amp; chips &lt;after&gt;')
})

test('turns headings, paragraphs and lists into HTML', () => {
  const html = toHtml('# Title\n\nOne line\nand the next.\n\n- first\n- second\n  goes on\n\n## After')
  assert.equal(html, '<h1>Title</h1>\n<p>One line and the next.</p>\n<ul>\n<li>first</li>\n<li>second goes on</li>\n</ul>\n<h2>After</h2>')
})

test('finds links to nowhere', () => {
  assert.deepEqual(emptyLinks('[a](https://guildpennon.com) [b]() [c](#)'), ['[b]()', '[c](#)'])
})

test('the winter draft has no link to nowhere', () => {
  const draft = readFileSync(new URL('../drafts/2026-winter.md', import.meta.url), 'utf8')
  assert.deepEqual(emptyLinks(draft), [])
})
