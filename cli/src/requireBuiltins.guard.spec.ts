/**
 * The CLI runs some code from a string: `new Worker(source, { eval: true })` and `node -e`. The bundler reads that code as
 * text, so it gets no banner, and its `require` or `import` looks a name up from the working folder. This guard keeps
 * that code to Node's built-ins (docs/plans/2026-12-10-bundle-no-load-by-name-design.md, goal 6). It reads each non-test
 * file under cli/src as code, so a comment or a regular expression is no finding:
 * - In a string or template literal, where that code is: every `import(`, `import … from` and `export … from` names a
 *   built-in (`import type` loads nothing), and every `require` is a call on one, but in prose (`may require
 *   interaction`) and an option (`--require`).
 * - In the file's own code: `require` is only ever called on one built-in. Its own imports are the bundler's to resolve
 *   and the build's to check (goal 3), so an `import(` outside a literal is none of this guard's.
 * - In both: no `createRequire` and no `_load`, which load any name, whatever comes after them.
 * A built-in is a name as Node takes it (`node:test`; `test` is none), and not `module`, which holds those two.
 */
import { readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { sourceFiles } from './testing/sourceFiles.js'

const SRC = __dirname

/** Whether code may load [name]: a Node built-in, as Node takes it, but `module`. */
const loadable = (name: string): boolean => isBuiltin(name) && name.replace(/^node:/, '') !== 'module'

/** The names that load any module: `createRequire(…)('x')`, `Module._load('x')`. */
const LOADER = /(?<![\w$])(?:createRequire|_load)(?![\w$])/g
/** `require` as a word, `module.require` among them. */
const REQUIRE = /(?<![\w$])require(?![\w$])/g
/** `import(`, not a method of that name. */
const IMPORT = /(?<![\w$.])import(?=\s*\()/g
/** A static import or re-export and the name it loads: `import x from 'y'`, `import 'y'`, `export * from 'y'`, with or
 *  without spaces (`import{x}from"y"`). */
const STATIC = /(?<![\w$.])(?:import|export)(?![\w$])\s*(?!type\s)(?:[\w$*{][^;'"`]*?(?<![\w$])from\s*)?\\?(['"])([^'"\\\s]*)\\?\1/g
/** A paren, as a call opens. */
const CALL = /\s*\(/y
/** A word after a space on the same line, as in prose. */
const WORD = /[ \t]+[A-Za-z]/y
/**
 * A call's one quoted name and nothing else. The quotes may be escaped, as in a quoted TS string that holds the code:
 * 'x=require(\'node:fs\')'. A variable, a template or an expression is not a name.
 */
const NAMED = /\s*\(\s*\\?(['"`])([^'"`\\\s]+)\\?\1\s*\)/y

/** The match of [pattern], a sticky one, in [text] at [index], or null. */
const at = (pattern: RegExp, text: string, index: number): RegExpExecArray | null => {
  pattern.lastIndex = index
  return pattern.exec(text)
}

/** Whether [text] at [index] goes on with a call on one name code may load. */
const callsLoadable = (text: string, index: number): boolean => {
  const name = at(NAMED, text, index)?.[2]
  return name !== undefined && loadable(name)
}

/** Whether the `require` at [index] in [text] is a direct call on a name code may load, or no code: prose or an option. */
const requireAllowed = (text: string, index: number): boolean => {
  const after = index + 'require'.length
  if (at(CALL, text, after)) return text[index - 1] !== '.' && callsLoadable(text, after)
  return text[index - 1] === '-' || at(WORD, text, after) !== null
}

/** Where in [text], a string or template literal as written, a load names no built-in. */
const literalHits = (text: string): number[] => [
  ...[...text.matchAll(LOADER)],
  ...[...text.matchAll(REQUIRE)].filter((found) => !requireAllowed(text, found.index)),
  ...[...text.matchAll(IMPORT)].filter((found) => !callsLoadable(text, found.index + 'import'.length)),
  ...[...text.matchAll(STATIC)].filter((found) => !loadable(found[2])),
].map((found) => found.index)

/** Whether [node], a `require` in code, is called on one name code may load: `require('node:fs')`. */
const requiresLoadable = (node: ts.Identifier): boolean => ts.isCallExpression(node.parent)
  && node.parent.expression === node && node.parent.arguments.length === 1
  && ts.isStringLiteralLike(node.parent.arguments[0]) && loadable(node.parent.arguments[0].text)

/** Each load in [source] that names no Node built-in, as `file:line: code`, in the order of the file. */
function loadHits(file: string, source: string): string[] {
  const kind = /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS
  const code = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind)
  const hits: number[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      hits.push(...literalHits(node.getText(code)).map((index) => node.getStart(code) + index))
    } else if (ts.isIdentifier(node) && (node.text.match(LOADER) || (node.text === 'require' && !requiresLoadable(node)))) {
      hits.push(node.getStart(code))
    }
    ts.forEachChild(node, visit)
  }
  visit(code)
  const lines = source.split('\n')
  return hits.sort((a, b) => a - b).map((index) => code.getLineAndCharacterOfPosition(index).line)
    .map((line) => `${file}:${line + 1}: ${lines[line].trim()}`)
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
    // Written with no space, as a bundler writes them.
    'const r = \'import{x}from"left-pad"\'',
    'const s = \'import"left-pad"\'',
    'const t = \'export*from"left-pad"\'',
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
    'const l = \'import{readFileSync}from"node:fs"\'',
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
    expect(hits, 'Code the CLI runs from a string loads Node built-ins only, each by its quoted name.').toEqual([])
  })
})
