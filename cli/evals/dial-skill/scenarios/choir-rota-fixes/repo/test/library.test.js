'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { libraryList } = require('../src/library')

const item = (id, title, composer) => ({ id, title, composer, voicing: 'SATB', copies: 40 })

test('files the library by title', () => {
  const list = libraryList([item('c', 'Sussex Carol', 'David Willcocks'), item('a', 'In the Bleak Midwinter', 'Harold Darke'), item('b', 'O Magnum Mysterium', 'Morten Lauridsen')])
  assert.deepEqual(list.map((one) => one.title), ['In the Bleak Midwinter', 'O Magnum Mysterium', 'Sussex Carol'])
})

test('files two settings of one title by composer', () => {
  const list = libraryList([item('b', 'Ave Verum Corpus', 'W. A. Mozart'), item('a', 'Ave Verum Corpus', 'Edward Elgar')])
  assert.deepEqual(list.map((one) => one.id), ['a', 'b'])
})
