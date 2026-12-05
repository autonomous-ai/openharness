import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const bundle = JSON.parse(readFileSync('print/bundle.json', 'utf8'))
const order = JSON.parse(readFileSync(new URL(`../print/${bundle.order}`, import.meta.url), 'utf8'))

test('the bundle names every page of the order once', () => {
  const pages = bundle.sections.flatMap(({ pages: [from, to] }) => Array.from({ length: to - from + 1 }, (_, i) => from + i))
  assert.deepEqual(pages, Array.from({ length: order.pages }, (_, i) => i + 1))
})

test('every section file exists', () => {
  for (const { source } of bundle.sections) assert.ok(existsSync(source), source)
})

test('every image sits on a page of the catalogue', () => {
  for (const { page, asset } of bundle.images) assert.ok(page >= 1 && page <= order.pages, asset)
})

test('a saddle-stitched book has a multiple of four pages', () => {
  assert.equal(order.pages % 4, 0)
})
