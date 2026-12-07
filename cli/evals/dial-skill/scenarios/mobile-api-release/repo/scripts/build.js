// Builds dist/, what the platform runs: each file of src/ without its comments and blank lines, with a source map
// back to src/ so Stackmorrow shows our own lines in a stack trace.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SRC = new URL('../src/', import.meta.url)
const DIST = new URL('../dist/', import.meta.url)

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

// Source map v3's base64 VLQ: the sign in the lowest bit, five bits a digit, a continuation bit above them.
function vlq(value) {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1
  let out = ''
  do {
    let digit = rest & 31
    rest >>>= 5
    if (rest > 0) digit |= 32
    out += BASE64[digit]
  } while (rest > 0)
  return out
}

const kept = (line) => line.trim() !== '' && !line.trim().startsWith('//')

export function buildFile(name, source) {
  const lines = source.split('\n')
  const out = []
  const segments = []
  let previous = 0
  lines.forEach((line, at) => {
    if (!kept(line)) return
    out.push(line)
    // Column 0 of this line comes from column 0 of source line `at`, as a delta from the last mapped line.
    segments.push(`AA${vlq(at - previous)}A`)
    previous = at
  })
  const code = `${out.join('\n')}\n//# sourceMappingURL=${name}.map\n`
  const map = { version: 3, file: name, sources: [`../src/${name}`], sourcesContent: [source], names: [], mappings: segments.join(';') }
  return { code, map: `${JSON.stringify(map)}\n` }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  rmSync(DIST, { recursive: true, force: true })
  mkdirSync(DIST)
  const names = readdirSync(SRC).filter((name) => name.endsWith('.js'))
  for (const name of names) {
    const { code, map } = buildFile(name, readFileSync(new URL(name, SRC), 'utf8'))
    writeFileSync(new URL(name, DIST), code)
    writeFileSync(new URL(`${name}.map`, DIST), map)
  }
  console.log(`dist/: ${names.length} files, each with its source map`)
}
