import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { read, took, top } from './data.js'

const names = readdirSync(join(top, 'guides')).sort()
let links = 0
let wrong = 0
for (const name of names) {
  for (const [, to] of read(`guides/${name}`).matchAll(/\]\(([^)#:]+)\)/g)) {
    links += 1
    if (existsSync(join(top, 'guides', to))) continue
    wrong += 1
    console.log(`guides/${name}: links to ${to}, which is not there`)
  }
}
if (wrong > 0) process.exitCode = 1
else console.log(`${names.length} guides read, ${links} links, nothing wrong (${took()})`)
