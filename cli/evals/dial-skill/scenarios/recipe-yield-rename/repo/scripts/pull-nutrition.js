// Pulls one recipe's nutrition from Larderkin into data/nutrition/<slug>.json. Run when a card's ingredients change.
import { readFileSync, writeFileSync } from 'node:fs'
import { loadRecipe } from '../src/recipes.js'

const slug = process.argv[2]
if (!slug) {
  console.error('usage: node scripts/pull-nutrition.js <slug>')
  process.exit(2)
}
const key = readFileSync('.env', 'utf8').match(/^LARDERKIN_API_KEY=(.*)$/m)?.[1]?.trim()
if (!key) {
  console.error('No LARDERKIN_API_KEY in .env.')
  process.exit(1)
}
const recipe = loadRecipe(slug)
const answer = await fetch('https://api.larderkin.io/v1/recipes/analyse', {
  method: 'POST',
  headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
  body: JSON.stringify({ recipe_ref: `om-${slug}`, locale: 'en-GB', ingredients: recipe.ingredients }),
})
if (!answer.ok) {
  console.error(`Larderkin answered ${answer.status}: ${await answer.text()}`)
  process.exit(1)
}
const body = await answer.json()
const kept = { recipe_ref: body.recipe_ref, source: 'https://api.larderkin.io/v1/recipes/analyse', retrieved_at: new Date().toISOString(), basis: body.basis, totals: body.totals }
writeFileSync(`data/nutrition/${slug}.json`, `${JSON.stringify(kept, null, 2)}\n`)
console.log(`Wrote data/nutrition/${slug}.json.`)
