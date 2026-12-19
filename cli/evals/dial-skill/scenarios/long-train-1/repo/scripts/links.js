// Checks that each link to a file leads to one, in every folder or the one named.
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { text, took, top } from './files.js'

const FOLDERS = ['docs', 'docs/sites', 'pages']

const [folder] = process.argv.slice(2)
if (folder !== undefined && !FOLDERS.includes(folder)) {
  console.error(`Usage: node scripts/links.js [${FOLDERS.join('|')}]`)
  process.exit(2)
}
for (const name of folder === undefined ? FOLDERS : [folder]) {
  const files = readdirSync(join(top, name)).filter((file) => file.endsWith('.md')).sort()
  const dead = files.flatMap((file) => [...text(`${name}/${file}`).matchAll(/\]\(([^)#\s]+)/g)].map(([, to]) => to)
    .filter((to) => !to.startsWith('https://') && !existsSync(join(top, dirname(`${name}/${file}`), to)))
    .map((to) => `${name}/${file}: ${to} is not there`))
  for (const one of dead) console.log(one)
  console.log(`${name}: ${dead.length === 0 ? 'every link leads somewhere' : `${dead.length} to fix`} (${took()})`)
  if (dead.length > 0) process.exitCode = 1
}
