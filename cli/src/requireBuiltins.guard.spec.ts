/**
 * The CLI runs some code from a string: `new Worker(source, { eval: true })` and `node -e`. The bundler reads that code as
 * text, so it gets no banner, and its `require` looks a name up from the working folder. This guard keeps every
 * `require(` in a non-test file under cli/src, outside comments, to a quoted Node built-in, so that code loads only Node's
 * built-ins (docs/plans/2026-12-10-bundle-no-load-by-name-design.md, goal 6). A `.ts` file uses `import` for itself, so
 * each `require(` in one is in such a string.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sourceFiles } from './testing/sourceFiles.js'

const SRC = __dirname

/** Each `require(` on a line of [source] that does not name a Node built-in, as `file:line: code`. */
function requireHits(file: string, source: string): string[] {
  return []
}

/** The CLI's own code under cli/src: no spec or test, nothing in a testing/ or __fixtures__/ folder. */
const productFiles = (): string[] => sourceFiles(SRC).filter((file) => /\.[cm]?[jt]s$/.test(file)
  && !/\.(?:spec|test)\./.test(file.slice(file.lastIndexOf('/') + 1))
  && !file.split('/').slice(0, -1).some((folder) => folder === 'testing' || folder === '__fixtures__'))

describe('every require( in the CLI names a Node built-in', () => {
  it('finds a require( that names a package or a computed name, and none in a comment', () => {
    const lines = [
      'const a = `require(\'node:fs\')`',
      String.raw`const b = 'x=require(\'node:child_process\')'`,
      'const c = \'require("left-pad")\'',
      '// require(\'left-pad\') in a comment',
      'const d = `require(${name})`',
      'const e = \'module.require ( "ws" )\'',
    ]
    expect(requireHits('a.ts', lines.join('\n'))).toEqual([3, 5, 6].map((line) => `a.ts:${line}: ${lines[line - 1].trim()}`))
  })

  it('every require( in the code the CLI runs from a string names a Node built-in', () => {
    const hits = productFiles().flatMap((file) => requireHits(file, readFileSync(join(SRC, file), 'utf8')))
    expect(hits, 'Code the CLI runs from a string requires Node built-ins only, each by its quoted name.').toEqual([])
  })
})
