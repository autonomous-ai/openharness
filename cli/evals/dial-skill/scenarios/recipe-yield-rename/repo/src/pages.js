import { listRecipes, loadRecipe } from './recipes.js'
import { renderRecipe } from './render.js'

export function recipePage(slug) {
  const recipe = loadRecipe(slug)
  return `<!doctype html>\n<html lang="en-GB">\n<head><meta charset="utf-8"><title>${recipe.title} · Oven March</title></head>\n<body>\n${renderRecipe(recipe)}\n</body>\n</html>\n`
}

export function indexPage() {
  const items = listRecipes().map((slug) => `<li><a href="/recipes/${slug}">${loadRecipe(slug).title}</a></li>`)
  return `<!doctype html>\n<html lang="en-GB">\n<head><meta charset="utf-8"><title>Recipes · Oven March</title></head>\n<body>\n<ul>\n${items.join('\n')}\n</ul>\n</body>\n</html>\n`
}
