'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { dispatchNote, FROM } = require('../src/dispatch.js')

const ORDER = {
  number: 'QG-20418',
  email: 'maud@quiltgather.com',
  firstName: 'Maud',
  carrier: 'parcelbird',
  tracking: 'PB 4471 22',
  items: [{ quantity: 2, name: 'Fat quarter bundle, Heather' }, { quantity: 1, name: 'Log Cabin pattern' }],
}

test('a dispatch note names the order, its items and its tracking page', () => {
  const note = dispatchNote(ORDER)
  assert.strictEqual(note.from, FROM)
  assert.strictEqual(note.to, ORDER.email)
  assert.match(note.subject, /QG-20418/)
  assert.match(note.text, /2 × Fat quarter bundle, Heather/)
  assert.match(note.text, /track\.quiltgather\.com\/parcelbird\/PB%204471%2022/)
})

test('a carrier with no tracking page is refused', () => {
  assert.throws(() => dispatchNote({ ...ORDER, carrier: 'pigeon' }), /no tracking page/)
})
