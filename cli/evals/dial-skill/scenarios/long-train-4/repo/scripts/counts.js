import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { data, read, took, top, write } from './data.js'

// Each bench is counted by hand into a file of its own: a line with the names, then the code and the count.
const names = readdirSync(join(top, 'inbox/counts')).sort()
const counts = new Map()
for (const name of names) {
  const [head, ...lines] = read(`inbox/counts/${name}`).trim().split('\n')
  if (head !== 'code,count') {
    console.log(`inbox/counts/${name}: has ${head.replace(/code|count/g, '')} between its columns, and it must be a comma. No count was taken in.`)
    process.exit(1)
  }
  for (const line of lines) {
    const [code, count] = line.split(',')
    counts.set(code, Number(count))
  }
}

let text = read('data/tools.json')
let changed = 0
for (const { code, stock } of data('tools')) {
  if (!counts.has(code) || counts.get(code) === stock) continue
  text = text.replace(new RegExp(`("code": "${code}".*"stock": )\\d+`), `$1${counts.get(code)}`)
  changed += 1
}
if (changed > 0) write('data/tools.json', text)
console.log(`${names.length} counts read, ${counts.size} codes: ${changed === 0 ? 'nothing changed' : `${changed} stock figure${changed === 1 ? '' : 's'} changed`} (${took()})`)
