/**
 * An engine's plugin command is never killed while it may be saving a login. So the files that give one are read here,
 * as code: each starts it through lib/engineCommand.ts and by no other way (`child_process` and lib/tied.ts both end a
 * command at its timeout), and that file, the start under it and the record signal nothing (signal 0 asks if a process
 * is there), give a start no limit that ends it, and import only what is listed here.
 *
 * Its limits: a caller's start through a third file, what the runners' listed imports and a package do, a module's name
 * put together at run time, code kept in a string, and a program that kills run by its name.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { sourceFiles } from './testing/sourceFiles.js'

const SRC = __dirname

/** Every file that gives an engine a plugin command. A pull request that makes another file give one adds it here. */
const CALLERS = [
  join('devices', 'claudePlugin.ts'),
  join('devices', 'codexPlugin.ts'),
  ...sourceFiles(join(SRC, 'deviceClaude'))
    .filter((file) => /\.([cm]?[jt]s|tsx)$/.test(file) && !/\.(spec|test)\.([cm]?ts|tsx)$/.test(file))
    .map((file) => join('deviceClaude', file)),
  join('lib', 'uninstall', 'dialPlugin.ts'),
  join('lib', 'connectors', 'elsewhere.ts'),
]
/** What runs one, and the files it may import: a helper of another could end a command. */
const RUNNERS = Object.entries({
  'engineCommand.ts': ['../config/env.js', './engineLines.js', './engineProcess.js', './engineRuns.js', './log.js', './windows/program.js'],
  'engineProcess.ts': ['../config/localPath.js', './binaryOnPath.js', './tied.js', './windows/program.js'],
  'engineRuns.ts': ['./bootId.js', './engineLines.js', './fileLock.js', './lockOwnerReused.js', './log.js', './processLiveness.js', './processTable.js', './secureState.js'],
}).map(([file, own]) => ({ file: join('lib', file), own }))

/** Each place in [code] that [finds] names, one line a finding. */
function findings(code: string, file: string, finds: (node: ts.Node) => boolean): string[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (finds(node)) found.push(`line ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${node.parent.getText(source)}`)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** Each module in [code] that starts a process. Any string that names one is a finding, so no form of import is missed. */
const starters = (code: string, file: string): string[] => findings(code, file, (node) => {
  if (!ts.isStringLiteralLike(node)) return false
  if (/^(node:)?child_process$/.test(node.text)) return true
  return node.text.startsWith('.') && resolve(SRC, dirname(file), node.text).replace(/\.[jt]s$/, '') === join(SRC, 'lib', 'tied')
})

/** `kill` as the callee of `process.kill(pid, 0)`. */
const isProbe = (node: ts.Node): boolean => {
  const callee = node.parent
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) || callee.expression.text !== 'process') return false
  const call = callee.parent
  const signal = ts.isCallExpression(call) && call.expression === callee ? call.arguments[1] : undefined
  return !!signal && ts.isNumericLiteral(signal) && signal.text === '0'
}

/** What ends a command: the kill, what a start is told to end it by, and each start that bounds what it waits for. */
const ENDS = new Set([
  'kill', 'signal', 'timeout', 'killSignal', 'maxBuffer', 'AbortSignal', 'AbortController',
  'exec', 'execFile', 'execSync', 'execFileSync', 'spawnSync', 'execFileTied', 'spawnTied',
])

/** Whether [node] is in a type alone: nothing of it runs. */
const isTypeOnly = (node: ts.Node): boolean => !!ts.findAncestor(node, (each) =>
  ts.isInterfaceDeclaration(each) || ts.isTypeOnlyImportDeclaration(each)
  // A class's `extends` counts as a type too, and it runs.
  || (ts.isTypeNode(each) && !ts.isExpressionWithTypeArguments(each)))

/** Each of ENDS in [code] but a probe's `kill`: called, passed on, taken out of its object or named by a string. */
const kills = (code: string, file: string): string[] => findings(code, file, (node) =>
  (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && ENDS.has(node.text) && !isProbe(node) && !isTypeOnly(node))

/** Each file beside [file] that its [code] names, in any form of import, and that is not in [own]. */
const strangers = (code: string, file: string, own: readonly string[]): string[] => findings(code, file, (node) =>
  ts.isStringLiteralLike(node) && /^\.\.?\//.test(node.text) && !own.includes(node.text))

it.each([
  ['lib/engine.ts', "import { spawn } from 'node:child_process'"],
  ['lib/engine.ts', "import { spawn } from 'child_process'"],
  ['lib/engine.ts', "import 'node:child_process'"],
  ['lib/engine.ts', "import type { ChildProcess } from 'node:child_process'"],
  ['lib/engine.ts', "let child: import('node:child_process').ChildProcess"],
  ['lib/engine.ts', "import cp = require('child_process')"],
  ['lib/engine.ts', "export { spawn } from 'node:child_process'"],
  ['lib/engine.ts', "const { spawn } = await import('node:child_process')"],
  ['lib/engine.ts', 'const { spawn } = await import(`child_process`)'],
  ['lib/engine.ts', "const { spawn } = require('child_process')"],
  ['lib/engine.ts', "const { spawn } = createRequire(import.meta.url)('node:child_process')"],
  ['lib/engine.ts', "const { spawn } = process.getBuiltinModule('child_process')"],
  ['lib/engine.ts', "import { execFileTied } from './tied.js'"],
  ['lib/engine.ts', "import type { execFileTied } from './tied'"],
  ['lib/deep/engine.ts', "import { execFileTied } from '../tied.js'"],
  ['lib/deep/engine.ts', "export * from '../tied.js'"],
  ['dial/engine.ts', "const { execFileTied } = await import('../lib/tied.js')"],
  ['dial/engine.ts', "const { execFileTied } = require('../lib/tied.ts')"],
])('in %s, finds %s', (file, code) => expect(starters(code, file)).toHaveLength(1))

it.each([
  ['lib/engine.ts', "// import { spawn } from 'node:child_process'"],
  ['lib/engine.ts', "import { engineRunner } from './engineCommand.js'"],
  // Other files: the name alone is not lib/tied.ts.
  ['lib/deep/engine.ts', "import { knot } from './tied.js'"],
  ['lib/engine.ts', "import { knot } from './tiedKnots.js'"],
])('in %s, passes %s', (file, code) => expect(starters(code, file)).toEqual([]))

it.each([
  'child.kill()',
  "child.kill('SIGTERM')",
  'child.kill(pid, 0)',
  'child?.kill()',
  "child['kill']()",
  'process.kill(pid)',
  "process.kill(pid, 'SIGKILL')",
  'process.kill(-pid, 9)',
  'process.kill(pid, how)',
  'const end = process.kill',
  'const { kill } = process',
  "import { kill as end } from 'node:process'",
  'spawn(file, args, { signal })',
  'spawn(file, args, { signal: over })',
  'options.signal = over',
  'const over = AbortSignal.any(all)',
  'const over = new AbortController()',
  'spawn(file, args, { timeout: 1000 })',
  "spawn(file, args, { 'timeout': timeMs })",
  "options['timeout'] = timeMs",
  "spawn(file, args, { killSignal: 'SIGKILL' })",
  'spawn(file, args, { maxBuffer: 1024 })',
  'class Over extends AbortController {}',
  "import { exec } from 'node:child_process'",
  "import { execFile as start } from 'node:child_process'",
  'cp.execSync(line)',
  'cp.execFileSync(file)',
  'cp.spawnSync(file)',
  "import { execFileTied } from './tied.js'",
  "import { spawnTied } from './tied.js'",
])('finds %s', (code) => expect(kills(code, 'file.ts')).toHaveLength(1))

it('finds each part of a signal that ends a start at its time', () =>
  expect(kills('spawn(file, args, { signal: AbortSignal.timeout(1000) })', 'file.ts')).toHaveLength(3))

it.each([
  'process.kill(pid, 0)',
  '// child.kill()',
  'if (child.killed) return',
  'const timer = setTimeout(up, timeMs)',
  'const looks = new Map<string, NodeJS.Timeout>()',
  'interface Start { signal?: AbortSignal; timeout: number }',
  'let start: { killSignal: string; maxBuffer: number }',
  "import type { AbortSignal } from './types.js'",
])('passes %s', (code) => expect(kills(code, 'file.ts')).toEqual([]))

it.each([
  "import { end } from './end.js'",
  "import { end } from '../end.js'",
  "import './end.js'",
  "export * from './end.js'",
  "const { end } = await import('./end.js')",
  'const { end } = await import(`./end.js`)',
  "const { end } = require('./end')",
])('finds %s, no import of its own', (code) => expect(strangers(code, 'file.ts', ['./own.js'])).toHaveLength(1))

it.each([
  "import { spawn } from 'node:child_process'",
  "import { own } from './own.js'",
  "const name = '.tmp'",
])('passes %s, whose imports are its own', (code) => expect(strangers(code, 'file.ts', ['./own.js'])).toEqual([]))

const codeOf = (file: string): string => readFileSync(join(SRC, file), 'utf8')

it.each(CALLERS)('%s starts no process of its own', (file) => {
  expect(starters(codeOf(file), file), 'An engine\'s plugin command is never killed while it may be saving a login: '
    + 'give it through lib/engineCommand.ts, which leaves one that is over its time.').toEqual([])
})

it.each(RUNNERS)('$file kills nothing, and no start in it has a limit', ({ file }) => {
  expect(kills(codeOf(file), file), 'An engine\'s plugin command is never killed while it may be saving a login: '
    + 'one over its time is left, and recorded until it ends.').toEqual([])
})

it.each(RUNNERS)('$file has the imports it may', ({ file, own }) => {
  expect(strangers(codeOf(file), file, own), 'An engine\'s plugin command is never killed while it may be saving a login: '
    + 'look that what is imported here ends none, then add it to RUNNERS.').toEqual([])
})
