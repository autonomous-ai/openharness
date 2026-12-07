import { formatQuantity } from './format.js'

const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// A bake makes pieces, a meal serves portions: the card's ingredients tell which.
export function isBake(recipe) {
  return recipe.ingredients.some(({ item }) => /\b(flour|oats)\b/.test(item))
}

export function renderRecipe(recipe) {
  const makes = isBake(recipe) ? `Makes ${recipe.servings}` : `Serves ${recipe.servings}`
  return [
    '<article class="recipe">',
    `<h1>${escape(recipe.title)}</h1>`,
    `<p class="meta">${makes} · ${recipe.minutes} minutes</p>`,
    '<h2>Ingredients</h2>',
    '<ul class="ingredients">',
    ...recipe.ingredients.map((ingredient) => `<li>${escape(formatQuantity(ingredient))}</li>`),
    '</ul>',
    '<h2>Method</h2>',
    '<ol class="steps">',
    ...recipe.steps.map((step) => `<li>${escape(step)}</li>`),
    '</ol>',
    '</article>',
  ].join('\n')
}
