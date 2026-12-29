import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { courseLine, withTag } from '../src/courses.js'

const courses = JSON.parse(readFileSync('data/courses.json', 'utf8'))

test('lists a course with its price', () => {
  assert.equal(courseLine({ code: 'PA-03', name: 'Beginners Pasta', pence: 7500, about: 'Supper too.' }), 'PA-03  Beginners Pasta, £75.00. Supper too.')
})

test('filters by tag', () => {
  assert.deepEqual(withTag(courses, 'weekend').map(({ code }) => code), ['SD-14', 'GF-02'])
  assert.equal(withTag(courses).length, courses.length)
})

test('every booking is for a course we have', () => {
  const codes = new Set(courses.map(({ code }) => code))
  for (const { ref, course } of JSON.parse(readFileSync('data/bookings.json', 'utf8'))) assert.ok(codes.has(course), ref)
})
