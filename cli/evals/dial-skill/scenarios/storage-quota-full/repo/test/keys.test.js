'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { uploadKey } = require('../src/keys.js')

test('keeps a route under its member and a photo under its walk year', () => {
  assert.strictEqual(uploadKey({ member: 'kirsty-ord', file: 'Whitton Ridge.gpx', walkedOn: '2026-11-08' }), 'routes/kirsty-ord/whitton-ridge.gpx')
  assert.strictEqual(uploadKey({ member: 'kirsty-ord', file: 'Cairn at dawn.JPG', walkedOn: '2026-11-08' }), 'photos/2026/kirsty-ord/cairn-at-dawn.jpg')
})

test('takes no other kind of file', () => {
  assert.throws(() => uploadKey({ member: 'kirsty-ord', file: 'notes.docx', walkedOn: '2026-11-08' }), /only GPX routes/)
})
