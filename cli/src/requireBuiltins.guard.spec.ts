/**
 * The CLI runs some code from a string: `new Worker(source, { eval: true })` and `node -e`. The bundler reads that code as
 * text, so it gets no banner, and its `require` looks a name up from the working folder. This guard keeps every
 * `require(` in a non-test file under cli/src, outside comments, to a quoted Node built-in, so that code loads only Node's
 * built-ins (docs/plans/2026-12-10-bundle-no-load-by-name-design.md, goal 6). A `.ts` file uses `import` for itself, so
 * each `require(` in one is in such a string.
 */
import { readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sourceFiles, withoutComments } from './testing/sourceFiles.js'

const SRC = __dirname

/** Every call of `require`, `module.require` among them, with any spaces before its paren. */
const CALL = /\brequire\s*\(/g
/**
 * A call that names one module, quoted, and nothing else. The quotes may be escaped, as in a quoted TS string that holds
 * the code: 'x=require(\'node:fs\')'. A variable, a template or an expression is not a name.
 */
const NAMED = /\brequire\s*\(\s*\\?(['"])([^'"\\\s]+)\\?\1\s*\)/y

/** Whether the call CALL found at [at] in [code] names a Node built-in. */
const namesBuiltin = (code: string, at: number): boolean => {
  NAMED.lastIndex = at
  const name = NAMED.exec(code)?.[2]
  return name !== undefined && isBuiltin(name)
}

/** Each `require(` on a line of [source], outside comments, that does not name a Node built-in, as `file:line: code`. */
function loadHits(file: string, source: string): string[] {
  return withoutComments(source.split('\n'), false).flatMap((code, index) => [...code.matchAll(CALL)]
    .filter((call) => !namesBuiltin(code, call.index))
    .map(() => `${file}:${index + 1}: ${code.trim()}`))
}

/** The CLI's own code under cli/src: no spec or test, nothing in a testing/ or __fixtures__/ folder. */
const productFiles = (): string[] => sourceFiles(SRC).filter((file) => /\.[cm]?[jt]s$/.test(file)
  && !/\.(?:spec|test)\./.test(file.slice(file.lastIndexOf('/') + 1))
  && !file.split('/').slice(0, -1).some((folder) => folder === 'testing' || folder === '__fixtures__'))

describe('every load in the CLI names a Node built-in', () => {
  it('finds a require( that names a package or a computed name, and none in a comment', () => {
    const lines = [
      'const a = `require(\'node:fs\')`',
      String.raw`const b = 'x=require(\'node:child_process\')'`,
      'const c = \'require("left-pad")\'',
      '// require(\'left-pad\') in a comment',
      'const d = `require(${name})`',
      'const e = \'module.require ( "ws" )\'',
    ]
    expect(loadHits('a.ts', lines.join('\n'))).toEqual([3, 5, 6].map((line) => `a.ts:${line}: ${lines[line - 1].trim()}`))
  })

  it.each([
    'const a = \'createRequire(__filename)("node:fs")\'',
    "import { createRequire } from 'node:module'",
    'const b = \'await import("left-pad")\'',
    'const c = `await import(${name})`',
    'const d = \'import("sqlite")\'',
    'const e = `\nimport x from "left-pad"\n`',
    'const f = \'export * from "left-pad"\'',
    'const g = \'import "left-pad"\'',
    'const h = \'const r = require; r("left-pad")\'',
    'const i = \'(0, require)("left-pad")\'',
    'const j = `const fs = require\n("left-pad")`',
    'const k = \'require.call(null, "left-pad")\'',
    'const l = \'require.apply(null, ["left-pad"])\'',
    'const m = \'module.require("node:fs")\'',
    'const n = \'require("module")._load("left-pad")\'',
    'const o = \'module.constructor._load("left-pad")\'',
    'const p = \'require("test")\'',
    'const q = require',
    "module.require('node:fs')",
  ])('finds %s', (code) => expect(loadHits('a.ts', code)).not.toEqual([]))

  it.each([
    'const a = \'require("node:fs")\'',
    'const b = \'require("node:test")\'',
    String.raw`const c = 'x=require(\'node:child_process\')'`,
    'const d = \'const { request } = await import("node:http")\'',
    'const e = `\nimport { readFileSync } from "node:fs"\n`',
    'const f = \'import type { ExtensionAPI } from "left-pad"\'',
    'const g = \'new URL(import.meta.url)\'',
    "const h = await import('./engine.js')",
    'const i = await import(name)',
    '// require("left-pad") in a comment',
    '/* const r = require */',
    "const j = 'login may require interaction.'",
    "const k = ['-r', '--require', '--import']",
  ])('passes %s', (code) => expect(loadHits('a.ts', code)).toEqual([]))

  it('every load in the code the CLI runs from a string names a Node built-in', () => {
    const files = productFiles()
    // A scan that reads no file finds nothing, whatever the code strings hold.
    expect(files).not.toEqual([])
    const hits = files.flatMap((file) => loadHits(file, readFileSync(join(SRC, file), 'utf8')))
    expect(hits, 'Code the CLI runs from a string requires Node built-ins only, each by its quoted name.').toEqual([])
  })
})
