// Prints which section is on which page, as the bundle has it: what the designer checks the layout against.
import { readFileSync } from 'node:fs'

const bundle = JSON.parse(readFileSync('print/bundle.json', 'utf8'))
for (const { pages: [from, to], source } of bundle.sections) {
  console.log(`${from === to ? String(from) : `${from}-${to}`}`.padEnd(8) + source)
}
