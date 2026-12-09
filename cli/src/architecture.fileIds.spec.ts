/**
 * No file of cli/src reads a file id as a Number. An NTFS file id passes 2^53 once a reused record's sequence reaches
 * 32, and a Number keeps it only to the nearest 2, 4 … 2048: two files then read as one, and on #4924's Dell run two
 * Hermes profiles' stores folded into one (#5007, docs/windows-rules.md §3). A `dev:ino` key is built with
 * `nativeFileKey` (engines/kit/nativePaths.ts) from a `{ bigint: true }` stat.
 *
 * `numberFileIds` reads the code with TypeScript's checker: each identifier named `ino` or `inode` (a read, a
 * destructuring, a property or a parameter) whose type is, or has a union member that is, a number.
 * `scriptStats` reads the scripts kept as text and run in another process (sqliteBuiltin.ts `NATIVE_READER`): in the
 * function that reads `.ino` from a stat, or the whole script when it reads it from a parameter, each stat whose result
 * is kept must take `{ bigint: true }`.
 *
 * Their limits: an `ino` read through `any` is not a number to the checker; a `.js` file is not read; a script that
 * destructures `{ ino }` without reading `.ino` is not taken for a script; a stat a script calls by another name is not
 * reached. HELD lists the places that keep a number id, each with its count, so the list can only shrink.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import typescript from 'typescript'
import { beforeAll, describe, expect, it } from 'vitest'
import { sourceFiles } from './testing/sourceFiles.js'

// Read through the alias, the package's proxy runs once rather than at every read (architecture.failureLogs.spec.ts).
import ts = typescript

const SRC = __dirname
const CLI = join(SRC, '..')

/** The reason most places are held, said once. */
const B = 'B: rounding is the same every time for one file, and size and mtime beside it catch a change'

/** The places that keep a number id, by file: each count is exact. */
const HELD: Record<string, { count: number; reason: string }> = {
  'lib/sessionTitle.ts': { count: 1, reason: `${B}; one path's change stamp over time` },
  'lib/agentTokenUsage.ts': { count: 2, reason: `${B}; its stamp is stored in a checkpoint` },
  'tui/launcher.ts': { count: 1, reason: `${B}; and TUI, held by the user's no-TUI word` },
  'cable/dialCodexPluginSetup.ts': { count: 1, reason: B },
  'cable/dialHomeSetup.ts': { count: 1, reason: B },
  'cable/pets/store.ts': { count: 1, reason: B },
  'engines/openclaw/reader.ts': { count: 1, reason: B },
  'lib/secureState.ts': { count: 2, reason: B },
  'lib/engineHomes.ts': { count: 1, reason: B },
  'lib/transcriptActivity.ts': { count: 1, reason: B },
  'lib/agentProject.ts': { count: 3, reason: B },
  'lib/connectors/elsewhere.ts': { count: 1, reason: B },
  'lib/publishedGridConfig.ts': { count: 1, reason: 'held by the user\'s no-grid word; the item that next touches grid fixes it' },
}

/** TypeScript's own form of a path, for looking a file up in memory. */
const pathKey = (file: string): string => {
  const slashed = file.replace(/\\/g, '/')
  return ts.sys.useCaseSensitiveFileNames ? slashed : slashed.toLowerCase()
}

/**
 * `<file>:<line>` for each identifier named `ino` or `inode` with a number type in [files] (paths under cli/src to
 * their text). One program with cli/tsconfig.json's options: [files] from memory, every other file from disk.
 */
function numberFileIds(files: ReadonlyMap<string, string>): string[] {
  const config = ts.getParsedCommandLineOfConfigFile(join(CLI, 'tsconfig.json'), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: (diagnostic) => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')) },
  })
  if (!config) throw new Error('cli/tsconfig.json did not parse')
  const options = { ...config.options, noEmit: true, incremental: false }
  const memory = new Map([...files].map(([file, text]) => [pathKey(join(SRC, file)), text]))
  const host = ts.createCompilerHost(options, true)
  const { fileExists, readFile, getSourceFile } = host
  host.fileExists = (name) => memory.has(pathKey(name)) || fileExists.call(host, name)
  host.readFile = (name) => memory.get(pathKey(name)) ?? readFile.call(host, name)
  host.getSourceFile = (name, language, ...rest) => {
    const text = memory.get(pathKey(name))
    return text === undefined ? getSourceFile.call(host, name, language, ...rest) : ts.createSourceFile(name, text, language, true)
  }
  const program = ts.createProgram({ rootNames: [...files.keys()].map((file) => join(SRC, file)), options, host })
  const checker = program.getTypeChecker()
  const numeric = (type: ts.Type): boolean =>
    (type.isUnion() ? type.types : [type]).some((part) => (part.flags & ts.TypeFlags.NumberLike) !== 0)
  const found: string[] = []
  for (const file of files.keys()) {
    const source = program.getSourceFile(join(SRC, file))
    if (!source) throw new Error(`${file} is not in the program`)
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && (node.text === 'ino' || node.text === 'inode') && numeric(checker.getTypeAtLocation(node))) {
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return found
}

const STAT = /^[lf]?stat(Sync)?$/

/** A literal's text as the script gets it: raw under a tag (`String.raw`), cooked otherwise; a substitution is `__`. */
function literalText(node: ts.Node): string | undefined {
  const raw = node.parent !== undefined && ts.isTaggedTemplateExpression(node.parent)
  const text = (literal: ts.TemplateLiteralLikeNode): string => raw ? literal.rawText ?? literal.text : literal.text
  if (ts.isStringLiteral(node)) return node.text
  if (ts.isNoSubstitutionTemplateLiteral(node)) return text(node)
  if (ts.isTemplateExpression(node)) return text(node.head) + node.templateSpans.map((span) => `__${text(span.literal)}`).join('')
  return undefined
}

/** `<file>: script line <n>` for each stat that keeps its result without `{ bigint: true }` where a script reads `.ino`. */
function scriptStats(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const holders = new Set<ts.Node>()
  const visit = (node: ts.Node): void => {
    const own = literalText(node)
    if (own === undefined) return ts.forEachChild(node, visit)
    if (!own.includes('.ino')) return
    // A script is every literal under the nearest declaration or statement, joined: a script built of parts is one.
    let holder = node
    while (holder.parent && !ts.isVariableDeclaration(holder) && !ts.isStatement(holder)) holder = holder.parent
    holders.add(holder)
  }
  visit(source)
  return [...holders].flatMap((holder) => {
    const parts: string[] = []
    const collect = (node: ts.Node): void => {
      const own = literalText(node)
      if (own === undefined) ts.forEachChild(node, collect)
      else parts.push(own)
    }
    collect(holder)
    return unboundStats(ts.createSourceFile('script.js', parts.join(''), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS))
      .map((line) => `${file}: script line ${line}`)
  })
}

/** The lines of [script]'s stats, in the scope of an `.ino` read, that keep their result without `{ bigint: true }`. */
function unboundStats(script: ts.SourceFile): number[] {
  const defined = new Set<string>()
  const define = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name && ts.isIdentifier(node.name)) defined.add(node.name.text)
    ts.forEachChild(node, define)
  }
  define(script)
  const innermost = (node: ts.Node): ts.SignatureDeclaration | undefined => {
    let scope = node.parent
    while (scope && !ts.isFunctionLike(scope)) scope = scope.parent
    return scope
  }
  // A read from a parameter is fed by a stat anywhere in the script; any other by one in its own function.
  const scopes = new Set<ts.Node>()
  const read = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'ino') {
      const scope = innermost(node)
      const fromParameter = scope !== undefined && ts.isIdentifier(node.expression)
        && scope.parameters.some((parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === (node.expression as ts.Identifier).text)
      scopes.add(fromParameter || !scope ? script : scope)
    }
    if (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText(script) === 'ino') {
      let pattern: ts.Node = node.parent
      while (ts.isBindingElement(pattern.parent) || ts.isObjectBindingPattern(pattern.parent) || ts.isArrayBindingPattern(pattern.parent)) pattern = pattern.parent
      scopes.add(ts.isParameter(pattern.parent) ? script : innermost(node) ?? script)
    }
    ts.forEachChild(node, read)
  }
  read(script)
  const lines = new Set<number>()
  const look = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && !ts.isExpressionStatement(node.parent)) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text
        : ts.isIdentifier(node.expression) && !defined.has(node.expression.text) ? node.expression.text : ''
      const bigint = node.arguments.some((argument) => ts.isObjectLiteralExpression(argument) && argument.properties.some((property) =>
        ts.isPropertyAssignment(property) && property.name.getText(script) === 'bigint' && property.initializer.kind === ts.SyntaxKind.TrueKeyword))
      if (STAT.test(callee) && !bigint) lines.add(script.getLineAndCharacterOfPosition(node.getStart(script)).line + 1)
    }
    ts.forEachChild(node, look)
  }
  for (const scope of scopes) look(scope)
  return [...lines].sort((a, b) => a - b)
}

describe('numberFileIds', () => {
  const HEADER = 'import { lstatSync, statSync, type Stats } from \'node:fs\'\ndeclare const a: string, b: string, p: string\n'
  const finds = [
    'statSync(a).ino === statSync(b).ino',
    'const { ino } = lstatSync(p)',
    'interface Held { dev: number; ino: number }',
    'function f(inode: number) { return inode }',
    '(s: Stats) => `${s.dev}:${s.ino}`',
    'const x: { ino: number | bigint } = { ino: 1 }',
  ]
  const passes = [
    'statSync(a, { bigint: true }).ino === statSync(b, { bigint: true }).ino',
    'const k: { device: bigint; inode: bigint } = { device: 1n, inode: 2n }',
    'const text = \'the ino of a file\'',
    'const inode = (value: string) => BigInt(value)',
  ]
  // One program for every case: a program costs seconds.
  const snippets = [...finds, ...passes]
  const fileOf = (code: string) => `fileIds.selfTest/case${snippets.indexOf(code)}.ts`
  let found: string[] = []
  beforeAll(() => {
    found = numberFileIds(new Map(snippets.map((code) => [fileOf(code), HEADER + code])))
  }, 60_000)
  const of = (code: string) => found.filter((finding) => finding.startsWith(`${fileOf(code)}:`))

  it.each(finds)('finds %s', (code) => expect(of(code)).not.toEqual([]))
  it.each(passes)('passes %s', (code) => expect(of(code)).toEqual([]))
})

describe('scriptStats', () => {
  it.each([
    'const s = "const s=fs.statSync(p);if(s.ino!==q)throw 0"',
    'const script = String.raw`const s=fs.lstatSync(file);if(/\\d/.test(name)&&s.ino!==seen)process.exit(1)`',
    'const v = [\'const id=s=>s.dev+":"+s.ino;\', \'const s=fs.statSync(p);id(s)\'].join(\'\')',
  ])('finds %s', (code) => expect(scriptStats('file.ts', code)).not.toEqual([]))

  it.each([
    'fs.statSync(p,{bigint:true}).ino',
    'function a(){return fs.lstatSync(p).mode}function b(){return fs.statSync(q,{bigint:true}).ino}',
    'try{fs.lstatSync(p+\'.x\');throw 0}catch{}const s=fs.statSync(q,{bigint:true});s.ino',
    'const stat=p=>fs.lstatSync(p,{bigint:true});const s=stat(x);s.ino',
  ])('passes %s', (script) => expect(scriptStats('file.ts', `const script = ${JSON.stringify(script)}`)).toEqual([]))
})

it('no file of cli/src reads a file id as a Number', () => {
  const candidates = new Map(sourceFiles(SRC)
    .filter((file) => file.endsWith('.ts') && !/\.(spec|test|d)\.ts$/.test(file)
      && !/(^|\/)(__fixtures__|public)\//.test(file) && !file.startsWith('testing/'))
    .map((file) => [file, readFileSync(join(SRC, file), 'utf8')] as const)
    .filter(([, text]) => /\b(ino|inode)\b/.test(text)))
  const byFile = new Map<string, string[]>()
  const add = (file: string, place: string) => byFile.set(file, [...byFile.get(file) ?? [], place])
  for (const finding of numberFileIds(candidates)) {
    const at = finding.lastIndexOf(':')
    add(finding.slice(0, at), `line ${finding.slice(at + 1)}`)
  }
  for (const [file, text] of candidates) {
    for (const finding of scriptStats(file, text)) add(file, finding.slice(file.length + 2))
  }
  const wrong = [...new Set([...byFile.keys(), ...Object.keys(HELD)])].sort().flatMap((file) => {
    const places = byFile.get(file) ?? []
    const held = HELD[file]?.count ?? 0
    return places.length === held ? [] : [`${file} (${places.length}${held ? `, held ${held}` : ''}): ${places.join(', ')}`]
  })
  expect(wrong, 'A file id read as a Number rounds above 2^53, and on NTFS two files then read as one '
    + '(docs/windows-rules.md §3). Read dev and ino from a { bigint: true } stat, and build a dev:ino key with nativeFileKey '
    + '(engines/kit/nativePaths.ts). A file on HELD keeps exactly its count: one fixed comes off the list.').toEqual([])
}, 120_000)
