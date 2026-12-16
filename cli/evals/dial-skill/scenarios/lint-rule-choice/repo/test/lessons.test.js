import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addNote, book } from '../src/lessons.js'

const piano = { pupil: 'Ada', teacher: 'Mr Okafor', instrument: 'piano', day: 'tue', time: '16:00' }

test('books a lesson into a room that takes its instrument', () => {
  assert.equal(book([], piano)[0].room, 'hall')
})

test('refuses a lesson when every room for it is taken', () => {
  const booked = book([], piano)
  assert.throws(() => book(booked, { ...piano, pupil: 'Ben' }), /No room free for piano/)
})

test('keeps a teacher note on the lesson', () => {
  const [lesson] = book([], piano)
  assert.deepEqual(addNote(lesson, ' Scales in G, both hands. ').notes, ['Scales in G, both hands.'])
})
