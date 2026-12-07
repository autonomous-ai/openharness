'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { loadRecords, loadRegister } = require('../src/records')
const { signedUrl } = require('../src/mountrill')

test('every record has an accession number, a title and an image file', () => {
  for (const record of loadRecords()) {
    assert.match(record.accession, /^QH\.(L\.)?\d{4}\.\d+(\.\d+)?$/)
    assert.ok(record.title)
    assert.match(record.image.file, /\.jpg$/)
  }
})

test('the register has one row per rights id', () => {
  const ids = loadRegister().map((row) => row.rights_id)
  assert.equal(new Set(ids).size, ids.length)
})

test('signs the path and the width', () => {
  const url = signedUrl('qh-1974-1.jpg', { width: 1200, account: 'quoinhall', key: 'k' })
  assert.match(url, /^https:\/\/img\.mountrill\.io\/quoinhall\/qh-1974-1\.jpg\?w=1200&s=[0-9a-f]{16}$/)
  assert.notEqual(url, signedUrl('qh-1974-1.jpg', { width: 400, account: 'quoinhall', key: 'k' }))
})

test('refuses to sign without an account and key', () => {
  assert.throws(() => signedUrl('a.jpg', { width: 400 }), /MOUNTRILL_KEY/)
})
