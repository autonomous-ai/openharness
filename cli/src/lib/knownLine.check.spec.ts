/**
 * The known-line check (#5378): a person-facing error line is made one way, a known line chosen by its kind from an
 * area's table (lib/knownLine.ts). This spec reads the source, not the lines: a walk over `(path, text)` pairs, syntax
 * only (`ts.createSourceFile`, no type checker), so its fixtures are strings and one case reads the real cli/src
 * (docs/plans/2026-12-15-known-line-check-design.md).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, posix, relative, sep } from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

import { answerFailure, KIND_OF_CODE, SHARED_MACHINE_LINES } from '../services/sharedMachines.js'
import { CORE_FILES, readPathList } from '../testing/coreGate.js'
import type { PortFailure } from './sharedMachinesPort.js'

/** One source file: its path relative to cli/src, `/`-separated, and its text. */
interface Source { path: string; text: string }

type Rule = 'table' | 'port-failure'

/** A rule broken at `'<path>:<line>'`. */
interface Finding { at: string; rule: Rule }

interface Walked { findings: Finding[]; knownLineClasses: string[]; constructions: Record<string, string[]> }

/** What each real-tree failure prints. */
const WHY: Record<Rule, string> = {
  table: 'A KnownLines table is words written here: string literals, or a spread of another table by name.',
  'port-failure': 'PortFailure carries a status and a code, never words: its line is chosen by the code (services/sharedMachines.ts).',
}

const SRC = join(__dirname, '..')

/** Where a name is declared: its module, relative to cli/src, and its name there. */
interface Origin { module: string; name: string }

/** `KnownLine`, `lineOf` and `KnownLines` are these only when they come from here: other modules have a `lineOf`. */
const KNOWN_LINE_MODULE = 'lib/knownLine.ts'

/** One source, parsed, with the names it binds at its top. */
interface Parsed {
  path: string
  file: ts.SourceFile
  /** Each name an import binds: a named import's origin (re-exports not yet followed), or a namespace's module. */
  imports: Map<string, Origin | { namespace: string }>
  /** The names the file declares at its top. */
  declares: Set<string>
  /** Each name the file exports from elsewhere or under another name, and what it names. */
  exports: Map<string, Origin>
  /** The modules it re-exports whole (`export * from`). */
  stars: string[]
}

/** [specifier] as a module relative to cli/src: `.js` is its `.ts`; a package stays as it is. */
function moduleOf(importer: string, specifier: string): string {
  return specifier.startsWith('.') ? posix.join(posix.dirname(importer), specifier).replace(/\.js$/, '.ts') : specifier
}

function parse({ path, text }: Source): Parsed {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const parsed: Parsed = { path, file, imports: new Map(), declares: new Set(), exports: new Map(), stars: [] }
  const bind = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) parsed.declares.add(name.text)
    else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bind(element.name)
  }
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.importClause) {
      const module = moduleOf(path, statement.moduleSpecifier.text)
      const { name, namedBindings } = statement.importClause
      if (name) parsed.imports.set(name.text, { module, name: 'default' })
      if (namedBindings && ts.isNamespaceImport(namedBindings)) parsed.imports.set(namedBindings.name.text, { namespace: module })
      else for (const element of namedBindings?.elements ?? [])
        parsed.imports.set(element.name.text, { module, name: (element.propertyName ?? element.name).text })
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) bind(declaration.name)
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)
      || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name) {
      parsed.declares.add(statement.name.text)
    }
  }
  // After the imports: `import { a }` then `export { a }` names the import's origin.
  for (const statement of file.statements) {
    if (!ts.isExportDeclaration(statement)) continue
    const from = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
      ? moduleOf(path, statement.moduleSpecifier.text) : undefined
    if (!statement.exportClause) {
      if (from) parsed.stars.push(from)
    } else if (ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) {
        const local = (element.propertyName ?? element.name).text
        const imported = from ? undefined : parsed.imports.get(local)
        parsed.exports.set(element.name.text, from ? { module: from, name: local }
          : imported && !('namespace' in imported) ? imported : { module: path, name: local })
      }
    }
  }
  return parsed
}

/** The node's 1-based line, as a finding names it. */
function lineAt(parsed: Parsed, node: ts.Node): string {
  return `${parsed.path}:${parsed.file.getLineAndCharacterOfPosition(node.getStart(parsed.file)).line + 1}`
}

/** [expression] with its parentheses and casts taken off, and the casts it went through, outermost first. */
function unwrap(expression: ts.Expression): { inner: ts.Expression; casts: ts.Expression[] } {
  const casts: ts.Expression[] = []
  let inner = expression
  for (;;) {
    if (ts.isParenthesizedExpression(inner)) inner = inner.expression
    else if (ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner) || ts.isTypeAssertionExpression(inner)) {
      casts.push(inner)
      inner = inner.expression
    } else return { inner, casts }
  }
}

/**
 * The known-line check over [sources]: each a path relative to cli/src and its text, so a fixture is a string. Syntax
 * only: a name is matched by where it is declared, through imports, aliases, namespaces and re-exports among
 * [sources]; a module outside them is taken at its word.
 */
function walk(sources: readonly Source[], notFolded: readonly string[]): Walked {
  const files = new Map(sources.map((source) => [source.path, parse(source)]))

  /** [origin] followed through the re-exports of the modules among [sources]. */
  const follow = (origin: Origin, seen = new Set<string>()): Origin => {
    const key = `${origin.module}#${origin.name}`
    const file = files.get(origin.module)
    if (!file || seen.has(key)) return origin
    seen.add(key)
    const exported = file.exports.get(origin.name)
    if (exported) return follow(exported, seen)
    if (file.declares.has(origin.name)) return origin
    for (const star of file.stars) {
      const found = follow({ module: star, name: origin.name }, seen)
      if (files.get(found.module)?.declares.has(found.name)) return found
    }
    return origin
  }

  /** Where the name [node] (`Name`, `ns.Name` or the type `ns.Name`) of [file] is declared, as the file's top sees it. */
  const originOf = (file: Parsed, node: ts.Node): Origin | null => {
    if (ts.isIdentifier(node)) {
      const imported = file.imports.get(node.text)
      if (imported) return 'namespace' in imported ? null : follow(imported)
      return file.declares.has(node.text) ? { module: file.path, name: node.text } : null
    }
    const [left, right] = ts.isPropertyAccessExpression(node) ? [node.expression, node.name]
      : ts.isQualifiedName(node) ? [node.left, node.right] : []
    if (!left || !right || !ts.isIdentifier(left) || !ts.isIdentifier(right)) return null
    const imported = file.imports.get(left.text)
    return imported && 'namespace' in imported ? follow({ module: imported.namespace, name: right.text }) : null
  }
  const isKnown = (origin: Origin | null, name: string): boolean => origin?.module === KNOWN_LINE_MODULE && origin.name === name
  const isKnownLines = (file: Parsed, type: ts.TypeNode | undefined): boolean =>
    !!type && ts.isTypeReferenceNode(type) && isKnown(originOf(file, type.typeName), 'KnownLines')
  const isTableCast = (file: Parsed, node: ts.Node): boolean =>
    (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) && isKnownLines(file, node.type)

  // Pass 1: every table site, and the top-level ones by origin. A parameter is never one: a function that takes a
  // table is given one (the named residual, design).
  const sites: Array<{ file: Parsed; node: ts.Node; value: ts.Expression | undefined }> = []
  const tableSites = new Set<string>()
  for (const file of files.values()) {
    const checked = new Set<ts.Node>()
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) {
        const { inner, casts } = node.initializer ? unwrap(node.initializer) : { inner: undefined, casts: [] }
        if (isKnownLines(file, node.type) || casts.some((cast) => isTableCast(file, cast))) {
          // A cast that is a declaration's own initializer is checked once, as that declaration.
          for (const cast of casts) checked.add(cast)
          sites.push({ file, node, value: inner })
          if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && ts.isSourceFile(node.parent.parent.parent))
            tableSites.add(`${file.path}#${node.name.text}`)
        }
      } else if (isTableCast(file, node) && !checked.has(node)) {
        const { inner, casts } = unwrap(node as ts.Expression)
        for (const cast of casts) checked.add(cast)
        sites.push({ file, node, value: inner })
      }
      ts.forEachChild(node, visit)
    }
    visit(file.file)
  }

  // Pass 2: a table is an object literal of string literals, and spreads of other tables by name.
  const isTableName = (file: Parsed, node: ts.Expression): boolean => {
    const origin = ts.isIdentifier(node) ? originOf(file, node) : null
    return !!origin && tableSites.has(`${origin.module}#${origin.name}`)
  }
  const isTable = (file: Parsed, value: ts.Expression | undefined): boolean =>
    !!value && ts.isObjectLiteralExpression(value) && value.properties.every((member) => ts.isPropertyAssignment(member)
      ? !ts.isComputedPropertyName(member.name)
        && (ts.isStringLiteral(member.initializer) || ts.isNoSubstitutionTemplateLiteral(member.initializer))
      : ts.isSpreadAssignment(member) && isTableName(file, member.expression))
  const findings: Finding[] = sites.filter(({ file, value }) => !isTable(file, value))
    .map(({ file, node }) => ({ at: lineAt(file, node), rule: 'table' }))
  return { findings, knownLineClasses: [], constructions: {} }
}

/** Every source file under cli/src but specs, tests, `testing/` and the core's files. */
function realTree(): Source[] {
  const core = new Set(readPathList(join(SRC, CORE_FILES)))
  const sources: Source[] = []
  const visit = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name)
      const path = relative(SRC, full).split(sep).join('/')
      if (entry.isDirectory()) {
        if (path !== 'testing') visit(full)
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.test.ts') && !core.has(path)) {
        sources.push({ path, text: readFileSync(full, 'utf8') })
      }
    }
  }
  visit(SRC)
  return sources
}

/**
 * PortFailure's shape in [text] (lib/sharedMachinesPort.ts, read only: a core file): exactly
 * `{ failed: { status: number; code: string } }`, so no words ride along with a refusal (#5391 took its message away).
 * One finding at the interface's line when it differs, at line 1 when there is none.
 */
function portFailureShape(path: string, text: string): Finding[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const port = file.statements.find((statement): statement is ts.InterfaceDeclaration =>
    ts.isInterfaceDeclaration(statement) && statement.name.text === 'PortFailure')
  /** [members] are exactly [want]: each a plain property, by name, of the type [want] says. */
  const exactly = (members: ts.NodeArray<ts.TypeElement>, want: Record<string, (type: ts.TypeNode) => boolean>): boolean =>
    members.length === Object.keys(want).length && members.every((member) => ts.isPropertySignature(member)
      && !member.questionToken && ts.isIdentifier(member.name) && Object.hasOwn(want, member.name.text)
      && !!member.type && want[member.name.text]?.(member.type) === true)
  const keyword = (kind: ts.SyntaxKind) => (type: ts.TypeNode): boolean => type.kind === kind
  const ok = !!port && !port.heritageClauses && !port.typeParameters && exactly(port.members, {
    failed: (type) => ts.isTypeLiteralNode(type)
      && exactly(type.members, { status: keyword(ts.SyntaxKind.NumberKeyword), code: keyword(ts.SyntaxKind.StringKeyword) }),
  })
  if (ok) return []
  const line = port ? file.getLineAndCharacterOfPosition(port.getStart(file)).line + 1 : 1
  return [{ at: `${path}:${line}`, rule: 'port-failure' }]
}

let walked: Walked | undefined
/** The real tree's walk, made once for every case that reads it. */
function realWalk(): Walked {
  walked ??= walk(realTree(), [])
  return walked
}

describe('the known-line check (#5378)', () => {
  it('a KnownLines table holds only words written here: a ${…}, an identifier, a call, a computed key, a shorthand and a spread of a non-table each fail (#5378)', () => {
    const table = (body: string): Source => ({ path: 'area/lines.ts', text:
      `import type { KnownLines } from '../lib/knownLine.js'\nimport { OTHER, make } from './other.js'\nconst x = 'w'\n` +
      `export const LINES: KnownLines<'a'> = {\n  ${body}\n}` })
    for (const body of ['a: `said ${x}`', 'a: x', 'a: make()', '[x]: \'A.\'', 'a', '...OTHER, a: \'A.\'', '...make(), a: \'A.\''])
      expect(walk([table(body)], []).findings, body).toEqual([{ at: 'area/lines.ts:4', rule: 'table' }])
    // A cast or a satisfies is a table site too, wherever it is.
    expect(walk([{ path: 'b.ts', text: "import type { KnownLines } from './lib/knownLine.js'\nconst y = 'w'\nexport const B = { a: y } satisfies KnownLines<'a'>" }], []).findings)
      .toEqual([{ at: 'b.ts:3', rule: 'table' }])
  })

  it('a table may spread another table by name; a KnownLines parameter, a kind cast and another module\'s KnownLines are not tables (#5378)', () => {
    // The real messages/sharedTabLines.ts and messages/sharedTabs.ts:165 shapes, the accountLine.ts:64 cast, and a
    // KnownLines type that is not lib/knownLine.ts's.
    const sources: Source[] = [
      { path: 'messages/lines.ts', text: "import type { KnownLines } from '../lib/knownLine.js'\nexport const T: KnownLines<'a' | 'b'> = { a: 'A.', b: `B {status}.` }\nexport const U: KnownLines<'a' | 'b'> = { ...T, a: 'A2.' }" },
      { path: 'messages/use.ts', text: "import { lineOf, type KnownLines } from '../lib/knownLine.js'\nimport { T } from './lines.js'\nconst dataOf = (code: string, lines: KnownLines<'a' | 'b'> = T) => lineOf(lines, code as 'a')" },
      { path: 'other/own.ts', text: "type KnownLines<K extends string> = Record<K, string>\nconst x = 'w'\nexport const V: KnownLines<'a'> = { a: x }" },
    ]
    expect(walk(sources, []).findings).toEqual([])
  })

  it('the real tree passes the walk (#5378)', () => {
    const { findings } = realWalk()
    expect(findings.map(({ at, rule }) => `${at}: ${WHY[rule]}`)).toEqual([])
  })
})

describe('PortFailure in the known-line check (#5378)', () => {
  it('PortFailure carries a status and a code, nothing else (#5378)', () => {
    const port = (body: string): Finding[] => portFailureShape('lib/sharedMachinesPort.ts', `\n${body}`)
    expect(port('export interface PortFailure { failed: { status: number; code: string } }')).toEqual([])
    // 4ff5b4a4c6's, before #5391 took its message away.
    for (const body of ['export interface PortFailure { failed: { status: number; code: string; message: string } }',
      'export interface PortFailure { failed: { status: number; code: string }; detail: string }',
      'export interface PortFailure { failed: { status: number; code: unknown } }', 'export type Other = 1'])
      expect(port(body), body).toEqual([{ at: `lib/sharedMachinesPort.ts:${body.startsWith('export interface') ? 2 : 1}`, rule: 'port-failure' }])
    expect(portFailureShape('lib/sharedMachinesPort.ts', readFileSync(join(SRC, 'lib', 'sharedMachinesPort.ts'), 'utf8'))).toEqual([])
  })

  it.each([...Object.keys(KIND_OF_CODE), 'SOMETHING_NEW', 'OUTSIDE-WORDS-5378 <b>said</b>'])(
    'a shared-machine refusal is told in a SHARED_MACHINE_LINES line, its status filled: %s (#5378)', (code) => {
      for (const status of [400, 404, 409, 502, 504]) {
        const failure: PortFailure = { failed: { status, code } }
        const { message } = answerFailure(failure, () => {})
        expect(Object.values(SHARED_MACHINE_LINES).map((line) => line.replace('{status}', String(status))), `${status} ${code}`).toContain(message)
      }
    })
})
