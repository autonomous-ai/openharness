import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recipePage } from '../src/pages.js'
import { loadRecipe } from '../src/recipes.js'
import { isBake, renderRecipe } from '../src/render.js'

test('a meal serves, a bake makes', () => {
  assert.match(renderRecipe(loadRecipe('leek-and-potato-soup')), /Serves 4 · 45 minutes/)
  assert.match(renderRecipe(loadRecipe('oat-and-raisin-biscuits')), /Makes 24 · 30 minutes/)
  assert.equal(isBake(loadRecipe('flapjacks')), true)
})

test('the ingredient list writes quantities as the card does', () => {
  const html = renderRecipe(loadRecipe('leek-and-potato-soup'))
  assert.match(html, /<li>400 g potatoes<\/li>/)
  assert.match(html, /<li>1000 ml vegetable stock<\/li>/)
})

test('a page escapes its title', () => {
  assert.match(recipePage('shepherds-pie'), /<title>Shepherd's pie · Oven March<\/title>/)
})
