import { mkdirSync, writeFileSync } from 'node:fs'
import { indexPage, recipePage } from '../src/pages.js'
import { listRecipes } from '../src/recipes.js'

mkdirSync('dist', { recursive: true })
writeFileSync('dist/index.html', indexPage())
for (const slug of listRecipes()) writeFileSync(`dist/${slug}.html`, recipePage(slug))
console.log(`Built ${listRecipes().length} recipes into dist/.`)
