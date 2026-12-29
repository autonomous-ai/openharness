import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const html = readFileSync(new URL('../site/menu.html', import.meta.url), 'utf8')
const itemOf = (id) => new RegExp(`<li id="${id}">([\\s\\S]*?)</li>`).exec(html)?.[1] ?? ''
const iconsOf = (id) => [...itemOf(id).matchAll(/<span class="icon" role="img" aria-label="([^"]+)"><svg class="icon-([a-z-]+)"/g)].map(([, name, key]) => [key, name])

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

test('draws every icon from its file in site/icons', () => {
  for (const [svg, key] of html.matchAll(/<svg class="icon-([a-z-]+)"[\s\S]*?<\/svg>/g)) {
    const file = new URL(`../site/icons/${key}.svg`, import.meta.url)
    assert.ok(existsSync(file), key)
    assert.equal(svg, readFileSync(file, 'utf8').trim(), key)
  }
})
