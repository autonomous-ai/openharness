import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DATA = new URL('../data/', import.meta.url).pathname

export function listRecipes() {
  return readdirSync(join(DATA, 'recipes')).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)).sort()
}

export function loadRecipe(slug) {
  const recipe = JSON.parse(readFileSync(join(DATA, 'recipes', `${slug}.json`), 'utf8'))
  if (!Number.isInteger(recipe.servings) || recipe.servings < 1) throw new Error(`${slug}: servings must be a whole number`)
  return recipe
}
