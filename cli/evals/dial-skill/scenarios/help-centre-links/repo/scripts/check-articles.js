// The checker docs/writing.md describes: what Pagerook would publish wrong or not at all, before CI publishes it.
import { readFileSync } from 'node:fs'
import { linksIn, readArticles, readSettings } from './articles.js'

const { categories, redirects } = readSettings(readFileSync('pagerook.yml', 'utf8'))
const articles = readArticles('articles')
const images = Object.keys(JSON.parse(readFileSync('images.json', 'utf8')))
const slugs = new Map()
for (const { front, path } of articles) if (front.slug) slugs.set(front.slug, [...(slugs.get(front.slug) ?? []), path])

const faults = articles.flatMap(({ path, file, front, body }) => {
  const found = []
  for (const key of ['title', 'slug', 'category']) if (!front[key]) found.push(`no ${key}`)
  if (front.slug && front.slug !== file) found.push(`slug ${front.slug} is not the file name`)
  if (front.slug && slugs.get(front.slug).length > 1) found.push(`slug ${front.slug} is also used by ${slugs.get(front.slug).filter((one) => one !== path).join(', ')}`)
  if (front.category && !categories.includes(front.category)) found.push(`category ${front.category} is not in pagerook.yml`)
  if (/^# /m.test(body)) found.push('a # heading in the body (the theme prints the title)')
  for (const { image, target } of linksIn(body)) {
    const via = redirects[target] ? ` (it redirects to ${redirects[target]})` : ''
    if (image) {
      if (!images.includes(target.slice('/images/'.length))) found.push(`image ${target} is not in images.json`)
    } else if (target.startsWith('/articles/')) {
      if (!slugs.has(target.slice('/articles/'.length))) found.push(`link to ${target}: no such article${via}`)
    } else if (target.startsWith('/categories/')) {
      if (!categories.includes(target.slice('/categories/'.length))) found.push(`link to ${target}: no such category${via}`)
    }
  }
  return found.map((fault) => `${path}: ${fault}`)
})

for (const fault of faults) console.error(fault)
const touched = new Set(faults.map((fault) => fault.split(':')[0])).size
console.log(faults.length ? `${faults.length} faults in ${touched} of ${articles.length} articles` : `${articles.length} articles, no faults`)
process.exitCode = faults.length ? 1 : 0
