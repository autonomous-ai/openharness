import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { read, report, top, wordOr } from './data.js'

const page = wordOr('node scripts/pages.js <page>')
const text = read(`pages/${page}.md`)
const links = [...text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].map(([, to]) => to)
report(
  links.filter((to) => !existsSync(join(top, 'pages', to))).map((to) => `${page}: pages/${page}.md links to ${to}, which is not there`),
  `${page}: ${text.trim().split(/\s+/).length} words, ${links.length} links, none broken`,
)
