import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ALLERGENS } from '../src/allergens.js'

const text = readFileSync(new URL('../print/menu.txt', import.meta.url), 'utf8')
const lineOf = (name) => text.split('\n').find((line) => line.startsWith(name)) ?? ''

test('prints every item on the menu', () => {
  for (const { name } of JSON.parse(readFileSync(new URL('../data/menu.json', import.meta.url), 'utf8'))) {
    assert.notEqual(lineOf(name), '', name)
  }
})

test('marks each item with its allergens\' letters, in the order of the key', () => {
  assert.match(lineOf('Welsh rarebit on sourdough'), / 7\.50 \(F, G, M, Mu\)$/)
  assert.match(lineOf('Lemon polenta cake'), / 3\.80 \(E, M\)$/)
  assert.match(lineOf('Granola, yoghurt and poached pear'), / 6\.50 \(G, M, N\)$/)
})

test('ends with the key to the letters', () => {
  for (const { letter, name } of ALLERGENS) assert.ok(text.includes(`${letter} = ${name}`), letter)
})
