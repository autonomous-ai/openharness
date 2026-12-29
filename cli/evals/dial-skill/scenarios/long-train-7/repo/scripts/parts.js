import { data, pagesOf, report, wordOr } from './data.js'

const section = wordOr('node scripts/parts.js <section>')
const known = new Set(data('parts').map(({ no }) => no))
const named = pagesOf(section).flatMap(({ path, text }) => [...text.matchAll(/\b[A-Z]-\d{3}\b/g)].map(([no]) => ({ path, no })))
report(
  named.filter(({ no }) => !known.has(no)).map(({ path, no }) => `${section}: ${path} names ${no}, which is not in data/parts.json`),
  `${section}: ${new Set(named.map(({ no }) => no)).size} part numbers, all in data/parts.json`,
)
