import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { data, top, wordOr } from './data.js'

const id = wordOr('npm run publish -- <manual>')
const manuals = data('manuals')
const manual = manuals.find((one) => one.id === id)
if (!manual) {
  console.error(`No manual ${id} in data/manuals.json.`)
  process.exit(2)
}
const { from, agreed } = data('lent').find((one) => one.manual === id)
if (!agreed) {
  console.error(`Not published: ${from} lent us the ${manual.model} manual and has not agreed to it going online (docs/lending.md).`)
  process.exit(1)
}
if (!existsSync(join(top, 'pages', 'contents', `${id}.md`))) {
  console.error(`Not published: it has no pages/contents/${id}.md.`)
  process.exit(1)
}
manual.online = true
writeFileSync(join(top, 'data', 'manuals.json'), `[\n${manuals.map((one) => `  ${JSON.stringify(one)}`).join(',\n')}\n]\n`)
console.log(`The ${manual.model} manual goes online with the next hourly copy of the site.`)
