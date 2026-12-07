import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const exported = JSON.parse(readFileSync(new URL('../export/traymantle-menu.json', import.meta.url), 'utf8'))
const itemOf = (id) => exported.items.find(({ external_id }) => external_id === id)

test('exports every item on the menu', () => {
  const menu = JSON.parse(readFileSync(new URL('../data/menu.json', import.meta.url), 'utf8'))
  assert.deepEqual(exported.items.map(({ external_id }) => external_id), menu.map(({ id }) => id))
})

test('gives each item its allergens as Traymantle codes', () => {
  assert.deepEqual(itemOf('welsh-rarebit')?.allergens, ['FSH', 'GLU', 'MLK', 'MUS'])
  assert.deepEqual(itemOf('soup')?.allergens, ['CEL', 'GLU'])
  assert.deepEqual(itemOf('granola')?.allergens, ['GLU', 'MLK', 'NUT'])
  for (const item of exported.items) assert.ok(Array.isArray(item.allergens), item.external_id)
})
