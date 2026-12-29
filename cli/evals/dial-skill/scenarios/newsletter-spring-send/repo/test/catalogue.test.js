import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { merge, parseTitles } from '../src/catalogue.js'

const CSV = readFileSync(new URL('../data/spring-titles.csv', import.meta.url), 'utf8')

test('reads a title with a comma in it whole', () => {
  const titles = parseTitles(CSV)
  assert.equal(titles[0].title, 'Salt, Wind and Rope')
  assert.equal(titles[0].author, 'Ailsa Morrow')
  assert.equal(titles[0].price, 14.99)
  assert.equal(titles[3].title, 'Harbour Lights: A Year in Pictures')
})

test('adds a title once', () => {
  const one = { isbn: '1', title: 'A', published: '2027-01-01', price: 1 }
  assert.equal(merge([one], [one]).length, 1)
})
