// Writes public/menu.html from data/menu.json, and says how many dishes it holds and whether each lists its allergens.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { menuPage } from './menu.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const dishes = JSON.parse(readFileSync(join(ROOT, 'data', 'menu.json'), 'utf8'))
const missing = dishes.filter((dish) => !Array.isArray(dish.allergens)).map((dish) => dish.name)
mkdirSync(join(ROOT, 'public'), { recursive: true })
writeFileSync(join(ROOT, 'public', 'menu.html'), `${menuPage(dishes)}\n`)
console.log(missing.length === 0
  ? `Built public/menu.html: ${dishes.length} dishes, allergens on each`
  : `Built public/menu.html: ${dishes.length} dishes, no allergens for ${missing.join(', ')}`)
