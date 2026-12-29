// Checks a page's links to the site's own pages.
import { COLLECTIONS, PAGES, pick, read } from './data.js'

const name = pick(PAGES, 'page')
const links = [...read('pages', `${name}.md`).matchAll(/\]\((\/[^)#]*)(#[^)]*)?\)/g)].map(([, path]) => path)
const broken = links.filter((path) => path !== '/' && !PAGES.includes(path.slice(1)) && !COLLECTIONS.includes(path.slice(1)))
const near = (path) => PAGES.find((page) => page.replace(/(.)\1/g, '$1') === path.slice(1).replace(/(.)\1/g, '$1'))
for (const path of broken) console.log(`pages/${name}.md: ${path} is no page${near(path) ? `, /${near(path)} is` : ''}`)
console.log(`pages/${name}.md: ${links.length} ${links.length === 1 ? 'link' : 'links'}, ${broken.length === 0 ? 'all good' : `${broken.length} broken`}`)
if (broken.length > 0) process.exitCode = 1
