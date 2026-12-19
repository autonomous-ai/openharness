import { data, nightOf, report, wordOr } from './data.js'

const { id } = nightOf(wordOr('node scripts/rota.js <night>'))
const posts = Object.entries(data('rota')[id] ?? {})
const known = new Set(data('volunteers'))
report(
  posts.filter(([, who]) => !known.has(who)).map(([post, who]) => `${id}: ${who}, at ${post} in data/rota.json, is not in data/volunteers.json`),
  `${id}: ${posts.length} posts, each with a volunteer we know`,
)
