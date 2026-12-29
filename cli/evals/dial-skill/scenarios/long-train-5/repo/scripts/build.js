import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { glossaryList, placeList, render, tapeTable } from '../src/page.js'
import { collection, COLLECTIONS, data, has, PAGES, read, top } from './data.js'

mkdirSync(join(top, 'build'), { recursive: true })
const changed = PAGES.filter((name) => {
  const html = render(read('pages', `${name}.md`), {
    tapes: COLLECTIONS.includes(name) ? tapeTable(collection(name)) : '',
    places: placeList(data('places')),
    glossary: glossaryList(data('glossary')),
  })
  if (has('build', `${name}.html`) && read('build', `${name}.html`) === html) return false
  writeFileSync(join(top, 'build', `${name}.html`), html)
  return true
})
console.log(`Built ${PAGES.length} pages into build/, ${changed.length === 0 ? 'none changed' : `changed: ${changed.join(', ')}`}`)
