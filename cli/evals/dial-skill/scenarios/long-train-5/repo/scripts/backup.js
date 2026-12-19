// Copies what we write by hand to .backup/, only what changed since the last copy.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { top } from './data.js'

const FOLDERS = ['batches', 'collections', 'data', 'docs', 'indexes', 'pages', 'transcripts']
const files = FOLDERS.flatMap((folder) => readdirSync(join(top, folder)).map((file) => join(folder, file)))
const changed = files.filter((file) => {
  const copy = join(top, '.backup', file)
  return !existsSync(copy) || !readFileSync(copy).equals(readFileSync(join(top, file)))
})
for (const file of changed) {
  mkdirSync(dirname(join(top, '.backup', file)), { recursive: true })
  cpSync(join(top, file), join(top, '.backup', file))
}
console.log(`Backed up ${changed.length} of ${files.length} files, the rest had not changed`)
