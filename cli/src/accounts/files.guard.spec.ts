/**
 * The accounts service shares its process, heap and event loop with fifteen others, on Windows with the core itself. So no
 * file here asks the system for a file and waits: one synchronous call on a folder that does not answer holds them all.
 * And none reads a file whole but a settings file (JSON or TOML, 8 MB at most), in READER alone: what else is read goes in
 * pieces (files.ts). This reads each file as code and finds a call that goes round that.
 *
 * It does not see a call by another name than its own, nor what a function of another folder does.
 */
import { readFileSync } from 'node:fs'
import * as childProcess from 'node:child_process'
import * as fs from 'node:fs'
import typescript from 'typescript'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { sourceFiles } from '../testing/sourceFiles.js'

// Read through the alias, the package's proxy runs once rather than at every read (architecture.failureLogs.spec.ts).
import ts = typescript

/** The one reader of a whole file. */
const READER = { file: 'files.ts', name: 'readSettings' }

/** Node's own, and those of lib/secureState.ts and lib/codexProfiles.ts whose name does not say that they wait for the disk. */
const WAITS = new Set([...Object.keys(fs), ...Object.keys(childProcess)].filter((name) => name.endsWith('Sync'))
  .concat('atomicWriteFile', 'atomicWriteJson', 'defaultCodexHome'))

const MESSAGE = 'Ask for a file with node:fs/promises, and read it with files.ts: readSettings for JSON and TOML, in pieces for the rest.'

/** Each name in [code] of a call that waits, and of one that reads a file whole outside [READER]. */
function faults(file: string, code: string): string[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  let readers = 0
  const visit = (node: ts.Node, reader: boolean): void => {
    if (file === READER.file && ts.isFunctionDeclaration(node) && node.name?.text === READER.name) { reader = true; readers++ }
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
      if (WAITS.has(node.text) || node.text === 'readFile' && !reader) {
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${node.text}`)
      }
    }
    ts.forEachChild(node, (child) => visit(child, reader))
  }
  visit(source, false)
  // Moved or renamed, it is looked for again rather than passed.
  return file === READER.file && readers !== 1 ? [...found, `${file}: no ${READER.name}`] : found
}

it.each([
  "import { statSync } from 'node:fs'",
  "import { readFileSync as own } from 'fs'",
  "import * as fs from 'node:fs'; fs.existsSync(path)",
  "import * as fs from 'node:fs'; fs['renameSync'](from, to)",
  "const { openSync: own } = await import('node:fs')",
  "execFileSync('git', ['status'])",
  "atomicWriteJson(file, value, 'cache')",
  "import { readFile } from 'node:fs/promises'",
  "import { readFile as own } from 'node:fs/promises'",
  "const text = await handle.readFile('utf8')",
  // The reader's name is the reader's in its own file alone.
  "async function readSettings(path) { return handle.readFile('utf8') }",
])('finds: %s', (code) => expect(faults('store.ts', code)).not.toEqual([]))

it.each([
  "import { open, stat } from 'node:fs/promises'; await stat(path)",
  "await atomicWriteJsonAsync(file, value, 'cache'); const kept = readState(file, parse)",
  '// readFileSync would hold the loop\n/* as readFile( would the heap */',
  "const ACCOUNTS = ['accounts_sync']",
  'const text = await readSettings(path)',
])('passes: %s', (code) => expect(faults('store.ts', code)).toEqual([]))

it('the reader alone reads a file whole, and waits for none either', () => {
  expect(faults(READER.file, "export function readSettings(path) { return handle.readFile('utf8') }")).toEqual([])
  expect(faults(READER.file, "function readSettings(path) {}\nfunction other() { return handle.readFile('utf8') }")).toEqual(['files.ts:2: readFile'])
  expect(faults(READER.file, 'function readSettings(path) { return readFileSync(path) }')).toEqual(['files.ts:1: readFileSync'])
  expect(faults(READER.file, 'function readWhole(path) {}')).toEqual(['files.ts: no readSettings'])
})

it('no file of the accounts waits for a file, or reads one whole but in the reader', () => {
  const files = sourceFiles(__dirname).filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
  expect(files).toContain(READER.file)
  expect(files.flatMap((file) => faults(file, readFileSync(join(__dirname, file), 'utf8'))), MESSAGE).toEqual([])
})
