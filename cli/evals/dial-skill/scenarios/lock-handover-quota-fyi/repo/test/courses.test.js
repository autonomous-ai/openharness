import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { courseList, longDate } from '../src/courses.js'

const courses = JSON.parse(readFileSync(new URL('../data/courses.json', import.meta.url), 'utf8'))

test('lists courses in date order', () => {
  assert.deepEqual(courseList(courses).map((course) => course.id), ['beginners-jan', 'tool-care', 'midland-bullock', 'hedge-planting'])
})

test('writes each date out in full', () => {
  assert.equal(longDate('2027-01-16'), '16 January 2027')
  assert.equal(courseList(courses).find((course) => course.id === 'hedge-planting').when, '6 March 2027')
})
