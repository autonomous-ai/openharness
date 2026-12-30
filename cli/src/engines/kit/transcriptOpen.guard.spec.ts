/**
 * A transcript is read through the same checks each time it is opened: the files and functions listed here open one
 * through engines/kit/transcriptOpen.ts, or keep an open of their own that names its flags. So this reads each as code and
 * finds an open that goes round them. The two watchers are lib/pathToWatch.spec.ts's.
 *
 * It does not see an open in a function these call, one by another name than its import's (`fs['openSync']`, a value
 * holding the module other than by `import` or `require`, the module assigned after its declaration, a member taken by a
 * nested destructure), or one by another member of the module (`copyFile`, `new ReadStream`, `openAsBlob`). A name bound to
 * openTranscriptSync counts as a descriptor wherever it is read in the same file or function.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import typescript from 'typescript'
import { expect, it } from 'vitest'

// Read through the alias, the package's proxy runs once rather than at every read (architecture.failureLogs.spec.ts).
import ts = typescript

const SRC = join(__dirname, '../..')

/** No open of its own anywhere in the file. */
const WHOLE = ['engines/worker/liveFiles.ts', 'lib/transcriptTail.ts', 'lib/transcriptPages.ts', 'lib/transcriptLines.ts',
  'lib/transcriptActivity.ts', 'lib/transcriptBoundary.ts', 'lib/attachTranscript.ts', 'watcher/watcher.ts',
  'engines/kit/projectFolder.ts', 'engines/kit/hookRules.ts', 'engines/kit/continuation.ts',
  'accounts/watch.ts', 'engines/claude/restartProfile.ts', 'engines/codex/restartProfile.ts', 'chief/decide/collect.ts']

/** No open of its own in the function: its file opens other files too. */
const FUNCTIONS = [
  ['engines/others/streams.ts', 'readFold'],
  ['lib/sessionTitle.ts', 'codexThreadName'],
  ['lib/sessionTitle.ts', 'ompSessionTitle'],
  ['engines/kit/sessionRecords.ts', 'readFirstRecord'],
  ['engines/codex/subagent.ts', 'readChildRollout'],
  ['engines/cursor/subagent.ts', 'childCompletion'],
  ['lib/sessionSearch/externals/support.ts', 'readHead'],
  ['lib/sessionSearch/externals/support.ts', 'readTail'],
  ['lib/sessionSearch/externals/support.ts', 'readText'],
  ['lib/sessionSearch/externals/support.ts', 'readJson'],
  ['services/sessionMigrate.ts', 'migrate'],
  ['cable/hosts/record.ts', 'readRecord'],
  ['lib/agentTokenUsage.ts', 'refresh'],
  ['accounts/files.ts', 'writePart'],
  ['accounts/files.ts', 'sameFor'],
  ['accounts/files.ts', 'linesFrom'],
] as const

/** An open of its own, which checks more than the opener does or cannot load it: but to create a file, it names O_NONBLOCK. */
const OWN_FLAGS = [
  ['engines/kit/nativeFiles.ts', 'read'],
  ['engines/kit/resumeRepair.ts', 'repairHistory'],
  ['lib/handoffFiles.ts', 'verifyHandoffVersion'],
  ['../hook/notify.mjs', 'isCodexSubagent'],
  // Never through a link, and the very file it looked at (#5900).
  ['accounts/codexHistory.ts', 'openSame'],
] as const

const OPENS = new Set(['open', 'openSync', 'openFile', 'readFile', 'readFileSync', 'createReadStream'])
const FS = /^(node:)?fs(\/promises)?$/

const MESSAGE = 'Open a transcript with openTranscript or openTranscriptSync (engines/kit/transcriptOpen.ts): '
  + 'it is read through the same checks each time.'
const FLAGS_MESSAGE = `${MESSAGE} An open listed under OWN_FLAGS names O_NONBLOCK.`

const visit = (node: ts.Node, each: (node: ts.Node) => void): void => {
  each(node)
  ts.forEachChild(node, (child) => visit(child, each))
}

const parse = (file: string, code: string): ts.SourceFile => ts.createSourceFile(file, code,
  { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone }, true,
  file.endsWith('.mjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS)

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)
  || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) ? unwrap(node.expression) : node

/** [node] with the parentheses and the like around it. */
const wrapped = (node: ts.Node): ts.Node => ts.isExpression(node.parent) && unwrap(node.parent) !== node.parent ? wrapped(node.parent) : node

const nameOf = (node: ts.Node): string | undefined => ts.isIdentifier(node) ? node.text
  : ts.isPropertyAccessExpression(node) ? node.name.text : undefined

const lineOf = (node: ts.Node): number => {
  const source = node.getSourceFile()
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
}

/** The call [node] is the callee of. */
const callOf = (node: ts.Node): ts.CallExpression | undefined => {
  const outer = wrapped(node)
  return ts.isCallExpression(outer.parent) && outer.parent.expression === outer ? outer.parent : undefined
}

/** An identifier that names something rather than reading it: a declaration's, a member's, an import's. `{ open }` reads. */
const isName = (node: ts.Identifier): boolean => {
  const parent = node.parent as ts.Node & { name?: ts.Node; propertyName?: ts.Node }
  return !ts.isShorthandPropertyAssignment(parent) && (parent.name === node || parent.propertyName === node)
}

/** Each use in [scope] of one of fs's opens: a call by its bare name, and a call or a value by any name imported for
 *  it or on the module itself. The same member of `this`, a handle or any other value is not fs's. */
function usesOfFs(source: ts.SourceFile, scope: ts.Node): ts.Node[] {
  const modules = new Set<string>()
  const imported = new Set<string>()
  const bind = (local: ts.Identifier, member: string): void => {
    if (member === 'default' || member === 'promises') modules.add(local.text)
    else if (OPENS.has(member)) imported.add(local.text)
  }
  const isFs = (node: ts.Expression): boolean => {
    const inner = unwrap(node)
    if (ts.isIdentifier(inner)) return modules.has(inner.text)
    if (ts.isPropertyAccessExpression(inner)) return (inner.name.text === 'promises' || inner.name.text === 'default') && isFs(inner.expression)
    return ts.isCallExpression(inner) && !!inner.arguments[0] && ts.isStringLiteralLike(inner.arguments[0]) && FS.test(inner.arguments[0].text)
      && (inner.expression.kind === ts.SyntaxKind.ImportKeyword || nameOf(inner.expression) === 'require')
  }
  visit(source, (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && FS.test(node.moduleSpecifier.text)) {
      const clause = node.importClause
      if (clause?.name) bind(clause.name, 'default')
      const named = clause?.namedBindings
      if (named && ts.isNamespaceImport(named)) bind(named.name, 'default')
      if (named && ts.isNamedImports(named)) for (const each of named.elements) bind(each.name, (each.propertyName ?? each.name).text)
    }
    if (ts.isVariableDeclaration(node) && node.initializer && isFs(node.initializer)) {
      if (ts.isIdentifier(node.name)) bind(node.name, 'default')
      if (ts.isObjectBindingPattern(node.name)) {
        for (const each of node.name.elements) if (ts.isIdentifier(each.name)) bind(each.name, nameOf(each.propertyName ?? each.name) ?? '')
      }
    }
  })
  const found: ts.Node[] = []
  visit(scope, (node) => {
    if (ts.isPropertyAccessExpression(node) && OPENS.has(node.name.text) && isFs(node.expression)) found.push(node)
    if (!ts.isIdentifier(node) || isName(node) || ts.isTypeQueryNode(node.parent)) return
    if (imported.has(node.text) || OPENS.has(node.text) && callOf(node)) found.push(node)
  })
  return found
}

/** Each open in [scope] that is not the opener's. A read of the descriptor it gave is none. */
function opensIn(source: ts.SourceFile, scope: ts.Node): ts.Node[] {
  const descriptors = new Set<string>()
  visit(scope, (node) => {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return
    const value = unwrap(node.initializer)
    if (ts.isCallExpression(value) && nameOf(value.expression) === 'openTranscriptSync') descriptors.add(node.name.text)
  })
  return usesOfFs(source, scope).filter((use) => {
    const read = callOf(use)?.arguments[0]
    return !(read && nameOf(use) === 'readFileSync' && ts.isIdentifier(read) && descriptors.has(read.text))
  })
}

/** Every function in [source] by the name [name], however it is written. */
function functionsNamed(source: ts.SourceFile, name: string): ts.Node[] {
  const found: ts.Node[] = []
  visit(source, (node) => {
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body && node.name && nameOf(node.name) === name) found.push(node)
    if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) && nameOf(node.name) === name
      && node.initializer) {
      const value = unwrap(node.initializer)
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) found.push(value)
    }
  })
  return found
}

function wholeFaults(file: string, code: string): string[] {
  const source = parse(file, code)
  return opensIn(source, source).map((use) => `${file}:${lineOf(use)}`)
}

function functionFaults(file: string, name: string, code: string): string[] {
  const source = parse(file, code)
  const scopes = functionsNamed(source, name)
  if (!scopes.length) return [`${file} ${name}: no such function`]
  return scopes.flatMap((scope) => opensIn(source, scope)).map((use) => `${file} ${name}:${lineOf(use)}`)
}

/** The names and the strings [flags] is made of: `constants.O_RDONLY | constants.O_NONBLOCK`, `'wx'`. */
const flagsOf = (flags: ts.Expression | undefined): string[] => {
  if (!flags) return []
  const inner = unwrap(flags)
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.BarToken) return [...flagsOf(inner.left), ...flagsOf(inner.right)]
  return [ts.isStringLiteralLike(inner) ? inner.text : nameOf(inner) ?? '']
}

function flagFaults(file: string, name: string, code: string): string[] {
  const source = parse(file, code)
  const scopes = functionsNamed(source, name)
  if (!scopes.length) return [`${file} ${name}: no such function`]
  const opens = scopes.flatMap((scope) => opensIn(source, scope))
  if (!opens.length) return [`${file} ${name}: no open of its own`]
  return opens.filter((use) => !flagsOf(callOf(use)?.arguments[1]).some((flag) => ['O_NONBLOCK', 'O_CREAT', 'wx'].includes(flag)))
    .map((use) => `${file} ${name}:${lineOf(use)}`)
}

const read = (file: string): string => readFileSync(join(SRC, file), 'utf8')

it.each([
  ...[...OPENS].map((name) => `import { ${name} } from 'node:fs'; ${name}(path)`),
  'const fd = openSync(path)',
  'const handle = (open as any)(path, flags)',
  "import { open as openOwn } from 'fs/promises'; await openOwn(path)",
  "import fs from 'fs'; fs.openSync(path)",
  "import * as fsp from 'node:fs/promises'; await fsp.open(path)",
  "import { promises } from 'node:fs'; await promises.readFile(path)",
  "import * as fs from 'node:fs'; await fs.promises.open(path)",
  "(await import('node:fs/promises')).open(path)",
  "require('fs').readFileSync(path)",
  "const fs = await import('node:fs'); fs.createReadStream(path)",
  "const { open: own } = await import('node:fs/promises'); own(path)",
  // The open an option falls back to, or that is handed on.
  "import { open } from 'fs/promises'; class A { constructor(o) { this.openFile = o.openFile ?? open } }",
  "import { open } from 'node:fs/promises'; read({ open })",
  "import fs from 'node:fs'; const own = fs.openSync",
  // A descriptor only when the opener gave it.
  'const fd = find(path); readFileSync(fd)',
  'const fd = openTranscriptSync(path); readFileSync(path)',
])('finds in a file: %s', (code) => expect(wholeFaults('file.ts', code)).not.toEqual([]))

it.each([
  "const handle = await openTranscript(path); await handle.readFile('utf8')",
  'const input = (await openTranscript(path)).createReadStream()',
  "const fd = openTranscriptSync(path); try { raw = readFileSync(fd, 'utf8') } finally { closeSync(fd) }",
  'class A { constructor(private openFile = openTranscript) {} read() { return this.openFile(path) } }',
  "import type { FileHandle } from 'node:fs/promises'; import { stat } from 'node:fs/promises'; await stat(path)",
  'const live = { open, close }; live.open(path)',
])('passes in a file: %s', (code) => expect(wholeFaults('file.ts', code)).toEqual([]))

it.each([
  'function own() { openSync(path) }',
  'async function own(path) { const inner = () => readFile(path); return inner() }',
  'class A { private async own() { await open(path) } }',
  'const own = async (path: string) => readFile(path)',
  'const all = { own(path) { return openSync(path) } }',
  'const all = { own: function (path) { return openSync(path) } }',
  'class A { own = () => createReadStream(path) }',
  // Moved or renamed, it is looked for again rather than passed.
  'function other() {}',
  'declare function own(): void',
])('finds in a function: %s', (code) => expect(functionFaults('file.ts', 'own', code)).not.toEqual([]))

it.each([
  'function own() { return openTranscriptSync(path) } function other() { openSync(path) }',
  'class A { own() { return openTranscript(path) } other = () => readFile(path) }',
])('passes in a function: %s', (code) => expect(functionFaults('file.ts', 'own', code)).toEqual([]))

it.each([
  'function own() { openSync(path) }',
  "function own() { openSync(path, 'r') }",
  'function own() { openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW) }',
  'function own() { openSync(path, plain ? constants.O_RDONLY : constants.O_NONBLOCK) }',
  'function own() { openSync(path, constants.O_NONBLOCK); openSync(other, constants.O_RDONLY) }',
  "function own() { openSync(made, 'wx'); openSync(path, constants.O_RDONLY) }",
  'function own() { readFileSync(path) }',
  'function own() { return openTranscriptSync(path) }',
  'function other() { openSync(path, constants.O_NONBLOCK) }',
])('finds in the flags: %s', (code) => expect(flagFaults('file.ts', 'own', code)).not.toEqual([]))

it.each([
  'function own() { openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW) }',
  "function own() { openSync(path, (constants.O_RDONLY | constants.O_NONBLOCK)); openSync(made, 'wx', 0o600) }",
  'function own() { openSync(path, O_NONBLOCK); openSync(made, constants.O_WRONLY | constants.O_CREAT) }',
])('passes in the flags: %s', (code) => expect(flagFaults('file.ts', 'own', code)).toEqual([]))

it('a file that reads transcripts opens none on its own', () => {
  expect(WHOLE.flatMap((file) => wholeFaults(file, read(file))), MESSAGE).toEqual([])
})

it('a function that reads a transcript opens none on its own', () => {
  expect(FUNCTIONS.flatMap(([file, name]) => functionFaults(file, name, read(file))), MESSAGE).toEqual([])
})

it('a transcript opened with flags of its own is opened with the same one', () => {
  expect(OWN_FLAGS.flatMap(([file, name]) => flagFaults(file, name, read(file))), FLAGS_MESSAGE).toEqual([])
})

it('the file of the watch guard takes only a type from chokidar: what else loads it loads no watcher', () => {
  expect(read('lib/pathToWatch.ts').match(/^.*['"`]chokidar\b.*$/gm)).toEqual(["import type { FSWatcher } from 'chokidar'"])
})
