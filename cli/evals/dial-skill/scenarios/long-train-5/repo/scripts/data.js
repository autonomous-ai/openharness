import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const top = join(import.meta.dirname, '..')
export const read = (...path) => readFileSync(join(top, ...path), 'utf8')
export const data = (name) => JSON.parse(read('data', `${name}.json`))
export const COLLECTIONS = readdirSync(join(top, 'collections')).map((file) => file.replace('.json', '')).sort()
export const PAGES = readdirSync(join(top, 'pages')).map((file) => file.replace('.md', '')).sort()
export const collection = (name) => JSON.parse(read('collections', `${name}.json`))
export const allTapes = () => COLLECTIONS.flatMap((name) => collection(name).tapes)
export const has = (...path) => existsSync(join(top, ...path))

// The one argument, which must be one of `known`.
export function pick(known, what) {
  const [name] = process.argv.slice(2)
  if (known.includes(name)) return name
  console.error(`Give a ${what}: ${known.join(', ')}`)
  process.exit(2)
}
