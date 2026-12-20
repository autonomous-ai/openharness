import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hoursOf } from '../src/hours.js'
import { page } from '../src/page.js'
import { teaList } from '../src/tea.js'

test('a shift is counted to the quarter of an hour', () => {
  assert.equal(hoursOf({ from: '19:00', to: '22:20' }), 3.25)
})

test('the tea list has every price in pounds', () => {
  assert.match(teaList([{ what: 'Tea', pence: 120 }]), /^Tea\s+£1\.20$/)
})

test('a page has its heading, its links and its list', () => {
  const html = page('# Hello\n\nSee [the hut](tea-hut.md).\n\n- one\n- two\n')
  assert.match(html, /<h1>Hello<\/h1>/)
  assert.match(html, /<a href="tea-hut\.html">the hut<\/a>/)
  assert.match(html, /<li>one<\/li>\n<li>two<\/li>/)
})
