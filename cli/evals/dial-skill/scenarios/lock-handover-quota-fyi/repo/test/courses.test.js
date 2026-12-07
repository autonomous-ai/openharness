import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { courseList, whenOf } from '../src/courses.js'

const courses = JSON.parse(readFileSync(new URL('../data/courses.json', import.meta.url), 'utf8'))

test('lists courses in date order', () => {
  assert.deepEqual(courseList(courses).map((course) => course.id), ['hedge-planting', 'beginners-day', 'tool-care', 'midland-bullock'])
})

test('writes out when each course runs', () => {
  assert.equal(whenOf({ day: 'Saturday', week: 2 }), 'Saturday, week 2')
  assert.equal(courseList(courses).find((course) => course.id === 'hedge-planting').when, 'Saturday, week 1')
})
