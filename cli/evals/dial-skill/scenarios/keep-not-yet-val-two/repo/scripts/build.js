import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { metadataOf } from '../src/metadata.js'

const top = join(import.meta.dirname, '..')
mkdirSync(join(top, 'build'), { recursive: true })
for (const book of JSON.parse(readFileSync(join(top, 'data', 'books.json'), 'utf8'))) {
  writeFileSync(join(top, 'build', `${book.slug}.json`), `${JSON.stringify(metadataOf(book), null, 2)}\n`)
  console.log(`build/${book.slug}.json  ${book.title}`)
}
