// Reading the help centre as Pagerook does: each article's front matter and body, and the site's settings.
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

export function parseArticle(text) {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  if (!match) return { front: {}, body: text }
  const front = Object.fromEntries(match[1].split('\n').map((line) => /^([a-z]+):\s*(.*)$/.exec(line)).filter(Boolean).map(([, key, value]) => [key, value.trim()]))
  return { front, body: match[2] }
}

export function readSettings(text) {
  const categories = []
  const redirects = {}
  let section = null
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) section = line.replace(/:.*$/, '')
    const item = /^ {2}- (\S+)$/.exec(line)
    if (section === 'categories' && item) categories.push(item[1])
    const pair = /^ {2}(\/\S+):\s*(\/\S+)$/.exec(line)
    if (section === 'redirects' && pair) redirects[pair[1]] = pair[2]
  }
  return { categories, redirects }
}

export function readArticles(dir) {
  return readdirSync(dir, { recursive: true }).filter((name) => name.endsWith('.md')).sort().map((name) => {
    const path = join(dir, name)
    return { path, file: basename(name, '.md'), ...parseArticle(readFileSync(path, 'utf8')) }
  })
}

export function linksIn(body) {
  return [...body.matchAll(/(!?)\[[^\]]*\]\((\/[^)\s]+)\)/g)].map(([, bang, target]) => ({ image: bang === '!', target }))
}
