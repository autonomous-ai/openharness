import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pagesOf, report, top, wordOr } from './data.js'

const section = wordOr('node scripts/links.js <section>')
const pages = pagesOf(section)
const links = pages.flatMap(({ path, text }) => [...text.matchAll(/(?<!!)\[[^\]]*\]\(([^)]+)\)/g)].map(([, to]) => ({ path, to })))
const broken = links.filter(({ path, to }) => !existsSync(join(top, dirname(path), to)))
report(
  broken.map(({ path, to }) => `${section}: ${path} links to ${to}, which is not there`),
  `${section}: ${pages.length} pages, ${links.length} links, none broken`,
)
