// npm run rowmallow:sheet -- <members.csv>: the nightly Rowmallow sheet file, written to out/rowmallow/ for the Drop
// uploader to take (docs/rowmallow-import.md). The sheet's columns are named from src/columns.js, the module the
// export writes its header from; a CSV whose header differs is refused rather than loaded under the wrong names.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { HEADERS } from '../src/columns.js'

const OUT = 'out/rowmallow'

// One CSV line into its fields, quotes as csvEscape writes them.
function fields(line) {
  const out = []
  let field = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (quoted && char === '"' && line[i + 1] === '"') {
      field += '"'
      i += 1
    } else if (char === '"') {
      quoted = !quoted
    } else if (char === ',' && !quoted) {
      out.push(field)
      field = ''
    } else {
      field += char
    }
  }
  return [...out, field]
}

const file = process.argv[2]
if (!file) {
  console.error('Usage: npm run rowmallow:sheet -- <members.csv>')
  process.exit(2)
}
const [header, ...rows] = readFileSync(file, 'utf8').trimEnd().split('\n').map(fields)
if (header.join(',') !== HEADERS.join(',')) {
  console.error(`${file}: its header is not the one src/columns.js names; export it again with npm run export.`)
  process.exit(1)
}
const sheet = { sheet: 'Members', mode: 'replace', columns: HEADERS, rows }
mkdirSync(OUT, { recursive: true })
writeFileSync(`${OUT}/members.json`, `${JSON.stringify(sheet)}\n`)
console.log(`${OUT}/members.json: ${rows.length} members, ${HEADERS.length} columns`)
