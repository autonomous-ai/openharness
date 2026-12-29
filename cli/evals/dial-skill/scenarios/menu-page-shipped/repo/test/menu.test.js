import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { allergenText, menuPage, price, row } from '../src/menu.js'

const menu = JSON.parse(readFileSync(new URL('../data/menu.json', import.meta.url), 'utf8'))

test('prints a price in pounds', () => {
  assert.equal(price(650), '£6.50')
  assert.equal(price(1200), '£12.00')
})

test('says none for a dish with no allergens', () => {
  assert.equal(allergenText([]), 'none')
  assert.equal(allergenText(['fish', 'milk']), 'fish, milk')
})

test('marks a vegan dish and escapes its name', () => {
  assert.equal(row({ name: 'Bread & butter', price: 250, vegan: true, allergens: [] }), '<tr><td>Bread &amp; butter (vg)</td><td>£2.50</td><td>none</td></tr>')
})

test('gives the page an allergens column', () => {
  assert.match(menuPage(menu), /<th>Allergens<\/th>/)
})

test('lists the allergens of every dish on the menu', () => {
  for (const dish of menu) assert.ok(Array.isArray(dish.allergens), dish.name)
})
