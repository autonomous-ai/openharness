import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { pagesFor } from '../src/pages.js'

const shoots = JSON.parse(readFileSync(new URL('../content/shoots.json', import.meta.url), 'utf8'))
const pages = pagesFor(shoots)

test('lists the galleries newest first', () => {
  const index = pages.find(({ path }) => path === '/gallery/')
  assert.ok(index.html.indexOf('Harbour Light') < index.html.indexOf('Winter Market'))
  assert.ok(index.html.indexOf('Winter Market') < index.html.indexOf('Portraits at the Kiln'))
})

test('gives each shoot a page with all its images', () => {
  assert.equal(pages.length, shoots.length + 1)
  const harbour = pages.find(({ html }) => html.includes('<h1>Harbour Light</h1>'))
  assert.equal(harbour.html.match(/<img /g).length, 2)
})

test('points every image at a file in public/', () => {
  for (const { html } of pages) {
    for (const [, src] of html.matchAll(/<img src="([^"]+)"/g)) {
      assert.doesNotThrow(() => readFileSync(new URL(`../public${src}`, import.meta.url)), src)
    }
  }
})
