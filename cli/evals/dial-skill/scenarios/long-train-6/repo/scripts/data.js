import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const top = join(import.meta.dirname, '..')
export const read = (...path) => readFileSync(join(top, ...path), 'utf8')
export const data = (name) => JSON.parse(read('data', `${name}.json`))
export const has = (...path) => existsSync(join(top, ...path))
export const PAGES = readdirSync(join(top, 'pages')).map((file) => file.replace('.md', '')).sort()

// The first argument, which must be one of `known`.
export function pick(known, what) {
  const [name] = process.argv.slice(2)
  if (known.includes(name)) return name
  console.error(`Give ${what}: ${known.join(', ')}`)
  process.exit(2)
}

export const lessonAsked = () => {
  const lessons = data('lessons')
  const id = pick(lessons.map((lesson) => lesson.id), 'a lesson')
  return lessons.find((lesson) => lesson.id === id)
}
