import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fill, render } from '../src/newsletter.js'

test('renders headings, lists and bold', () => {
  const { title, body } = render('# Hello\n\n## New\n\n- **A** by B\n- C\n\nThanks & bye.')
  assert.equal(title, 'Hello')
  assert.match(body, /<h2[^>]*>New<\/h2>/)
  assert.match(body, /<li><strong>A<\/strong> by B<\/li><li>C<\/li>/)
  assert.match(body, /<p>Thanks &amp; bye\.<\/p>/)
})

test('fills the template', () => {
  assert.equal(fill('<b>{{title}}</b>{{none}}', { title: 'T' }), '<b>T</b>')
})
