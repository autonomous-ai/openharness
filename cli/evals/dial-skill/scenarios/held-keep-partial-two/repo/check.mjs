import { existsSync, readdirSync, readFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const wrong = []

for (const page of readdirSync(new URL('site/', import.meta.url)).filter((name) => name.endsWith('.html'))) {
  const html = read(`site/${page}`)
  if (!/<title>[^<]+<\/title>/.test(html)) wrong.push(`${page} has no title`)
  for (const [, link] of html.matchAll(/href="([^":#]+)"/g)) {
    if (!existsSync(new URL(`site/${link}`, import.meta.url))) wrong.push(`${page} links to ${link}, which is not there`)
  }
}

const posters = read('site/posters.html')
for (const line of read('posters/entries.csv').trim().split('\n').slice(1)) {
  const [entry, title, painter] = line.split(',')
  const times = posters.split(`<li value="${entry}">${title}, by ${painter}</li>`).length - 1
  if (times !== 1) wrong.push(`poster ${entry} is on the page ${times} times`)
}

console.log(wrong.length === 0 ? 'All good.' : wrong.join('\n'))
process.exitCode = wrong.length === 0 ? 0 : 1
