import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { listRecipes, loadRecipe } from '../src/recipes.js'

test('every card loads, with its ingredients in known units', () => {
  for (const slug of listRecipes()) {
    const recipe = loadRecipe(slug)
    for (const { unit } of recipe.ingredients) assert.ok(['g', 'ml', 'tsp', 'tbsp', 'whole'].includes(unit), `${slug}: ${unit}`)
  }
})

test('every card has its Larderkin nutrition', () => {
  for (const slug of listRecipes()) assert.ok(existsSync(`data/nutrition/${slug}.json`), slug)
})
