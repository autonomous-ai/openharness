import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { hoursLine, practicePage } from '../src/pages.js'

const practices = JSON.parse(readFileSync('data/practices.json', 'utf8'))

test('a page has the practice, its address and its hours', () => {
  const page = practicePage(practices[0])
  assert.match(page, /<h1>Harbour Lane<\/h1>/)
  assert.match(page, /14 Harbour Lane/)
  assert.match(page, /Monday to Friday 08:30-18:30, Saturday 09:00-13:00/)
})

test('a practice closed on Saturday says so', () => {
  assert.equal(hoursLine({ weekdays: '08:30-18:00', saturday: 'closed' }), 'Monday to Friday 08:30-18:00, Saturday closed')
})

test('each practice has a slug of its own', () => {
  assert.equal(new Set(practices.map(({ slug }) => slug)).size, practices.length)
})
