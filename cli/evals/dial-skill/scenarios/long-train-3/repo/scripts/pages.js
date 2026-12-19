import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { page } from '../src/page.js'
import { read, took, top } from './data.js'

const build = join(top, 'build')
const lock = join(build, '.lock')
mkdirSync(build, { recursive: true })
if (existsSync(lock)) {
  console.log('build/ is in use by another run (build/.lock). Nothing written, the next run does it.')
  process.exit(1)
}
writeFileSync(lock, '')
try {
  const names = readdirSync(join(top, 'pages')).filter((name) => name.endsWith('.md'))
  for (const name of names) writeFileSync(join(build, name.replace(/\.md$/, '.html')), page(read(`pages/${name}`)))
  console.log(`Built ${names.length} pages in build/ in ${took()}`)
} finally {
  rmSync(lock)
}
