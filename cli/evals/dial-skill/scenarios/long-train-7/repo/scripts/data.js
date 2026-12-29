import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const top = join(import.meta.dirname, '..')
export const read = (path) => readFileSync(join(top, path), 'utf8')
export const data = (name) => JSON.parse(read(`data/${name}.json`))

// A section's pages, each with its text.
export function pagesOf(section) {
  return readdirSync(join(top, 'pages', section)).filter((name) => name.endsWith('.md')).sort()
    .map((name) => ({ path: `pages/${section}/${name}`, text: read(`pages/${section}/${name}`) }))
}

// The one word a script takes, or how to call it.
export function wordOr(usage) {
  const [word] = process.argv.slice(2)
  if (word) return word
  console.error(`Usage: ${usage}`)
  process.exit(2)
}

// Prints what a check found. Anything wrong makes it fail.
export function report(wrong, fine) {
  console.log(wrong.length > 0 ? wrong.join('\n') : fine)
  if (wrong.length > 0) process.exitCode = 1
}
