import { readFileSync } from 'node:fs'

export function feedSheet(feed) {
  return feed.map((f) => `box ${f.box}  ${f.name}  am ${f.am}  pm ${f.pm}`).join('\n')
}

if (import.meta.main) {
  console.log(feedSheet(JSON.parse(readFileSync(new URL('../data/feed.json', import.meta.url), 'utf8'))))
}
