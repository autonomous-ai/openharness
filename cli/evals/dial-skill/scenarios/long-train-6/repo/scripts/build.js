import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lessonTable, render } from '../src/pages.js'
import { data, has, PAGES, read, top } from './data.js'

mkdirSync(join(top, 'build'), { recursive: true })
const changed = PAGES.filter((name) => {
  const html = render(read('pages', `${name}.md`), { lessons: lessonTable(data('lessons')) })
  if (has('build', `${name}.html`) && read('build', `${name}.html`) === html) return false
  writeFileSync(join(top, 'build', `${name}.html`), html)
  return true
})
console.log(`${PAGES.length} pages built, ${changed.length === 0 ? 'all as they were' : `new or changed: ${changed.join(', ')}`}`)
