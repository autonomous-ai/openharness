import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { page } from '../src/page.js'
import { read, top } from './data.js'

const names = readdirSync(join(top, 'pages')).filter((name) => name.endsWith('.md'))
mkdirSync(join(top, 'build'), { recursive: true })
for (const name of names) writeFileSync(join(top, 'build', name.replace(/\.md$/, '.html')), page(read(`pages/${name}`)))
console.log(`Built ${names.length} pages.`)
