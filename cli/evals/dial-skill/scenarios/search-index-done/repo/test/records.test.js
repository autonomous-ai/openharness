import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { record, records, unindexed } from '../src/records.js'

const places = JSON.parse(readFileSync(new URL('../data/places.json', import.meta.url), 'utf8'))

test('makes a record a search can match by name, parish and summary', () => {
  assert.deepEqual(record({ slug: 'nab-end', name: 'Nab End', kind: 'farm', parish: 'Holt Bridge', summary: 'A farm.' }), {
    id: 'nab-end', title: 'Nab End', parish: 'Holt Bridge', kind: 'farm', text: 'Nab End, farm in Holt Bridge parish. A farm.', url: '/places/nab-end',
  })
})

test('finds a place it cannot index', () => {
  assert.deepEqual(unindexed([{ slug: 'a', name: 'A', parish: 'P' }, { slug: 'b', name: 'B' }]), ['b'])
})

test('indexes every place in the gazetteer, each once', () => {
  assert.deepEqual(unindexed(places), [])
  const ids = records(places).map(({ id }) => id)
  assert.equal(new Set(ids).size, places.length)
})

test('holds no township field', () => {
  for (const place of places) assert.equal('township' in place, false, place.slug)
})
