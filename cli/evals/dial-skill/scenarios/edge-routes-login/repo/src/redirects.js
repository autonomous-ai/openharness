// Edgebarrow's redirect matching, as its rules reference describes it, so npm test checks every redirect before a
// deploy. The edge itself never runs this file.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** A JSON file of the project, by its path from the project's root. */
export function readRuleFile(path) {
  return JSON.parse(readFileSync(join(root, path), 'utf8'))
}

/** Every rule, in the order Edgebarrow tries them: the files rules.json includes, each from top to bottom. */
export function loadRules() {
  const { rules } = readRuleFile('edgebarrow.json')
  const entry = readRuleFile(rules)
  if (entry.version !== 1) throw new Error(`${rules}: version ${entry.version}, expected 1`)
  return entry.include.flatMap((file) => readRuleFile(join(dirname(rules), file)))
}

const escape = (text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')

/** A rule's source as a regular expression, with the names of what it captures in order: `:name` is one path segment,
 *  a trailing `/*` is the rest of the path, if any. */
function compile(source) {
  const splat = source.endsWith('/*')
  const names = []
  const body = (splat ? source.slice(0, -2) : source).split('/').map((segment) => {
    if (!segment.startsWith(':')) return escape(segment)
    names.push(`:${segment.slice(1)}`)
    return '([^/]+)'
  }).join('/')
  if (splat) names.push('*')
  return { pattern: new RegExp(`^${body}${splat ? '(?:/(.*))?' : ''}$`), names }
}

/** Where Edgebarrow sends a request for `url` (a path with its query), or null when no rule matches it. A trailing
 *  slash is ignored, as the edge ignores it. */
export function resolve(rules, url) {
  const [path, query = ''] = url.split('?')
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path
  for (const rule of rules) {
    const { pattern, names } = compile(rule.source)
    const found = pattern.exec(trimmed)
    if (!found) continue
    let location = names.reduce((to, name, i) => to.replace(name, found[i + 1] ?? ''), rule.destination)
    if (rule.preserveQuery && query) location += `${location.includes('?') ? '&' : '?'}${query}`
    return { status: rule.permanent ? 308 : 307, location }
  }
  return null
}
