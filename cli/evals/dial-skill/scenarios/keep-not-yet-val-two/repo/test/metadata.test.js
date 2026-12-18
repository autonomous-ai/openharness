import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isIsbn } from '../src/isbn.js'
import { metadataOf, shortBlurb } from '../src/metadata.js'

const book = { slug: 'tin-psalter', isbn: '9799410277522', title: 'The Tin Psalter', author: 'Orla Keane', shelf: 'poetry', price_pence: 599, blurb: 'Poems.' }

test('an ISBN has thirteen digits and the right last one', () => {
  assert.equal(isIsbn('9799410277522'), true)
  assert.equal(isIsbn('9799410277523'), false)
  assert.equal(isIsbn('979941027752'), false)
})

test('a shop gets the book, and a wrong ISBN is refused by title', () => {
  assert.equal(metadataOf(book).title, 'The Tin Psalter')
  assert.throws(() => metadataOf({ ...book, isbn: '12' }), /The Tin Psalter: 12 is no ISBN/)
})

test('a short blurb stays as it is', () => {
  assert.equal(shortBlurb('Poems.'), 'Poems.')
})
