import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const html = readFileSync(new URL('../site/menu.html', import.meta.url), 'utf8')
const itemOf = (id) => new RegExp(`<li id="${id}">([\\s\\S]*?)</li>`).exec(html)?.[1] ?? ''
const iconsOf = (id) => [...itemOf(id).matchAll(/<img src="\/icons\/([a-z-]+)\.png" alt="([^"]+)"/g)].map(([, key, alt]) => [key, alt])

test('shows every item on the menu', () => {
  for (const { id } of JSON.parse(readFileSync(new URL('../data/menu.json', import.meta.url), 'utf8'))) {
    assert.notEqual(itemOf(id), '', id)
  }
})

test('shows an icon for each allergen on the kitchen sheet', () => {
  assert.deepEqual(iconsOf('welsh-rarebit').sort(), [['fish', 'Fish'], ['gluten', 'Gluten'], ['milk', 'Milk'], ['mustard', 'Mustard']])
  assert.deepEqual(iconsOf('granola').sort(), [['gluten', 'Gluten'], ['milk', 'Milk'], ['tree-nuts', 'Tree nuts']])
  assert.deepEqual(iconsOf('sesame-slaw').sort(), [['mustard', 'Mustard'], ['sesame', 'Sesame'], ['soya', 'Soya']])
})

test('points every icon at a file in site/icons', () => {
  for (const [, key] of html.matchAll(/<img src="\/icons\/([a-z-]+)\.png"/g)) {
    assert.ok(existsSync(new URL(`../site/icons/${key}.png`, import.meta.url)), key)
  }
})
