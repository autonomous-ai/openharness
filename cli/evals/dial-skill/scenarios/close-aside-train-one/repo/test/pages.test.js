import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coursePage, toolsPage } from '../src/pages.js'

const course = { id: 'spindle', title: 'Spindle turning', day: 'Wed', start: '18:00', end: '20:00', weeks: 6, tutor: 'Bettany Roe', price: 190 }

test('a course says its day in full, its length and its price', () => {
  const page = coursePage([course, { ...course, day: 'Sat', weeks: 1 }])
  assert.match(page, /<td>Wednesdays, 18:00 to 20:00<\/td><td>6 weeks<\/td>/)
  assert.match(page, /<td>Saturday, 18:00 to 20:00<\/td><td>one session<\/td>/)
  assert.match(page, /<td>£190<\/td>/)
})

test('a tool has a row with its bench', () => {
  assert.match(toolsPage([{ name: 'Bandsaw', bench: 11, use: 'Blanks' }]), /<tr><td>11<\/td><td>Bandsaw<\/td><td>Blanks<\/td><\/tr>/)
})
