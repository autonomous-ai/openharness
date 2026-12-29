// npm run banner -- <name>: writes build/banner-<name>.html, the banner as the site would draw it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { bannerHtml } from './banner.js'

const name = process.argv[2]
if (!name) {
  console.error('Usage: npm run banner -- <name>, a file in content/banners/, such as flood-closure')
  process.exit(2)
}
const file = `content/banners/${name}.md`
if (!existsSync(file)) {
  console.error(`No banner ${file}.`)
  process.exit(1)
}
mkdirSync('build', { recursive: true })
writeFileSync(`build/banner-${name}.html`, `${bannerHtml(readFileSync(file, 'utf8'))}\n`)
console.log(`Wrote build/banner-${name}.html.`)
