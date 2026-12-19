import assert from 'node:assert/strict'
import { test } from 'node:test'
import { kmOf } from '../src/distance.js'
import { trailsPage } from '../src/pages.js'

test('a tenth of a degree north is 11.1 km', () => {
  assert.equal(kmOf([[54.3, -2.7], [54.4, -2.7]]).toFixed(1), '11.1')
})

test('a trail has a section with its name and grade', () => {
  const page = trailsPage([{ id: 'heron-path', name: 'Heron Path', grade: 'easy', points: [[54.3, -2.7], [54.31, -2.7]] }])
  assert.match(page, /<section id="heron-path">\s*<h2>Heron Path<\/h2>/)
  assert.match(page, /1\.1 km.*, easy/)
})
