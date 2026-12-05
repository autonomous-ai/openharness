// Lists every analytics event the code sends and the file that sends it, to compare with docs/events.md.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const files = readdirSync('src', { recursive: true }).filter((name) => name.endsWith('.js')).map((name) => join('src', name))
for (const file of files.sort()) {
  for (const [, event] of readFileSync(file, 'utf8').matchAll(/track\('([a-z_$]+)'/g)) console.log(`${event.padEnd(22)}${file}`)
}
